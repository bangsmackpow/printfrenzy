import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { isRateLimited } from "@/utils/rateLimiter";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";
import { getDB } from "@/utils/cloudflare";
import { parseJsonBody, verifySameOrigin } from "@/utils/csrf";

interface ShippoMessage {
  text?: string;
  source?: string;
}

interface ShippoValidationResult {
  is_valid?: boolean;
}

interface ShippoAddressResponse {
  street1?: string;
  city?: string;
  state?: string;
  zip?: string;
  is_residential?: boolean;
  test?: ShippoValidationResult;
  validation_results?: ShippoValidationResult;
  messages?: ShippoMessage[];
}

interface ShippoShipmentResponse {
  rates?: unknown[];
}

interface ShippoTransactionResponse {
  status?: string;
  tracking_number?: string;
  label_url?: string;
  messages?: ShippoMessage[];
}

const sanitizeError = (e: unknown, context: Record<string, unknown> = {}) =>
  sharedSanitizeError(e, 'Shipping API failure', { route: '/api/shipping', ...context });

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}

// Atomic claim to serialize concurrent label purchases for the same order.
// Returns token on claim, 'LOCKED' on active contention, or throws on D1 outages.
async function tryClaimShipmentLock(db: D1Database, order: string, customer: string): Promise<string | 'LOCKED'> {
  const token = crypto.randomUUID();
  const insert = "INSERT INTO shipment_locks (order_number, customer_name, lock_token) VALUES (?, ?, ?)";
  try {
    await db.prepare(insert).bind(order, customer, token).run();
    return token;
  } catch (err) {
    if (!isUniqueConstraintError(err)) {
      throw err;
    }
    try {
      await db
        .prepare("DELETE FROM shipment_locks WHERE order_number = ? AND customer_name = ? AND created_at < datetime('now', '-90 seconds')")
        .bind(order, customer)
        .run();
      await db.prepare(insert).bind(order, customer, token).run();
      return token;
    } catch (retryErr) {
      if (!isUniqueConstraintError(retryErr)) {
        throw retryErr;
      }
      return 'LOCKED';
    }
  }
}

async function releaseShipmentLock(db: D1Database, order: string, customer: string, token: string): Promise<void> {
  try {
    await db
      .prepare("DELETE FROM shipment_locks WHERE order_number = ? AND customer_name = ? AND lock_token = ?")
      .bind(order, customer, token)
      .run();
  } catch {
    // best-effort; stale reaper cleans up if this fails
  }
}

function normAddr(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

function parseDimension(v: unknown, fallback: string): string | null {
  if (v === undefined || v === null || v === '') return fallback;
  const num = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isFinite(num) || num < 0.1 || num > 2000) return null;
  return String(num);
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);

  try {
    const db = await getDB();

    if (slug?.[0] === 'status') {
      const orderNumber = searchParams.get('order_number');
      const customerName = searchParams.get('customer_name');
      if (!orderNumber) return NextResponse.json({ error: "Missing order_number" }, { status: 400 });

      if (customerName) {
        const shipment = await db.prepare("SELECT tracking_number, label_url FROM shipments WHERE order_number = ? AND customer_name = ? ORDER BY created_at DESC LIMIT 1")
          .bind(orderNumber, customerName).first();
        return NextResponse.json({ shipment });
      }

      const rows = await db.prepare(
        "SELECT customer_name, tracking_number, label_url FROM shipments WHERE order_number = ? ORDER BY created_at DESC"
      ).bind(orderNumber).all<{ customer_name: string; tracking_number: string | null; label_url: string | null }>();

      const shipmentsByCustomer: Record<string, { tracking_number?: string; label_url?: string }> = {};
      for (const row of rows.results || []) {
        if (row.customer_name && !shipmentsByCustomer[row.customer_name]) {
          shipmentsByCustomer[row.customer_name] = {
            ...(row.tracking_number ? { tracking_number: row.tracking_number } : {}),
            ...(row.label_url ? { label_url: row.label_url } : {}),
          };
        }
      }
      return NextResponse.json({ shipmentsByCustomer });
    }

    const results = await db.prepare("SELECT * FROM shipments ORDER BY created_at DESC LIMIT 100").all();
    return NextResponse.json(results.results);
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail: user.email, slug });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  if (!verifySameOrigin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { slug } = await params;

  // H5: purchasing a label spends real money — require a live account, not a stale JWT.
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userEmail = user.email;

  try {
    const db = await getDB();

    if (slug?.[0] === 'rates') {
      if (db) {
        const limited = await isRateLimited(db, req, "fetch_rates", 10, 60, false, `user:${user.id}`);
        if (limited) {
          return NextResponse.json({ error: "Too many rate requests. Please wait a minute." }, { status: 429 });
        }
      }
      const SHIPPO_API_KEY = process.env.SHIPPO_API_KEY;
      if (!SHIPPO_API_KEY) {
        await log.error("Shippo API Key missing", { userEmail });
        return NextResponse.json({ error: "Configuration error" }, { status: 500 });
      }

      const senderJson = process.env.SHIPPO_SENDER_ADDRESS_JSON;
      if (!senderJson) {
        await log.error("SHIPPO_SENDER_ADDRESS_JSON missing", { userEmail });
        return NextResponse.json({ error: "Shipping sender address not configured" }, { status: 500 });
      }

      let senderAddress: Record<string, string>;
      try {
        senderAddress = JSON.parse(senderJson) as Record<string, string>;
      } catch (parseErr) {
        await log.error("Invalid SHIPPO_SENDER_ADDRESS_JSON", {
          userEmail,
          error: parseErr instanceof Error ? parseErr.message : String(parseErr),
        });
        return NextResponse.json({ error: "Shipping configuration error" }, { status: 500 });
      }

      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const customer_name = typeof body?.customer_name === 'string' ? body.customer_name.trim() : '';
      const street = typeof body?.street === 'string' ? body.street.trim() : '';
      const city = typeof body?.city === 'string' ? body.city.trim() : '';
      const state = typeof body?.state === 'string' ? body.state.trim().toUpperCase() : '';
      const zip = typeof body?.zip === 'string' ? body.zip.trim() : '';

      if (!street || !city || !state || !zip) {
        return NextResponse.json({ error: "Street, city, state, and ZIP are required" }, { status: 400 });
      }

      const finalWeight = parseDimension(body?.weight, "7");
      const finalLength = parseDimension(body?.length, "12");
      const finalWidth = parseDimension(body?.width, "11");
      const finalHeight = parseDimension(body?.height, "2");
      if (!finalWeight || !finalLength || !finalWidth || !finalHeight) {
        return NextResponse.json({ error: "Parcel weight and dimensions must be valid positive numbers" }, { status: 400 });
      }

      await log.info("Fetching shipping rates", { userEmail, customer: customer_name, zip });

      // ADDRESS VALIDATION via Shippo before creating shipment
      const validationWarnings: string[] = [];
      let correctedAddress: { street: string; city: string; state: string; zip: string } | null = null;
      let validatedStreet = street;
      let validatedCity = city;
      let validatedState = state;
      let validatedZip = zip;

      try {
        const validateRes = await fetch('https://api.goshippo.com/addresses/', {
          method: 'POST',
          headers: { 'Authorization': `ShippoToken ${SHIPPO_API_KEY}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            name: customer_name || "Customer",
            street1: street,
            city,
            state,
            zip,
            country: "US",
            validate: true
          })
        });

        if (validateRes.ok) {
          const validated = await validateRes.json() as ShippoAddressResponse;
          const testResult = validated.test || validated.validation_results;

          if (testResult) {
            if (testResult.is_valid === false) {
              const messages = (validated.messages || []).map((m) => m.text || m.source || JSON.stringify(m)).join('; ');
              await log.warn("Address validation failed", { userEmail, address: { street, city, state, zip }, messages });
              return NextResponse.json({
                error: "Invalid address",
                details: messages || "The address could not be validated by USPS. Please check and try again."
              }, { status: 400 });
            }

            if (testResult.is_valid === true) {
              const nextStreet = validated.street1 || street;
              const nextCity = validated.city || city;
              const nextState = validated.state || state;
              const nextZip = validated.zip || zip;
              const changed =
                normAddr(nextStreet) !== normAddr(street) ||
                normAddr(nextCity) !== normAddr(city) ||
                normAddr(nextState) !== normAddr(state) ||
                normAddr(nextZip) !== normAddr(zip);

              if (changed) {
                correctedAddress = {
                  street: nextStreet,
                  city: nextCity,
                  state: nextState,
                  zip: nextZip,
                };
                validatedStreet = nextStreet;
                validatedCity = nextCity;
                validatedState = nextState;
                validatedZip = nextZip;
                validationWarnings.push("Address was corrected by USPS");
              }
              if (validated.is_residential !== undefined) {
                validationWarnings.push(`USPS classified as: ${validated.is_residential ? 'Residential' : 'Commercial'}`);
              }
            }
          }
        }
      } catch (valErr) {
        await log.warn("Address validation skipped (non-critical)", {
          error: valErr instanceof Error ? valErr.message : 'Unknown',
          userEmail
        });
      }

      const toAddress = { name: customer_name || "Customer", street1: validatedStreet, city: validatedCity, state: validatedState, zip: validatedZip, country: "US" };
      const parcel = {
        length: finalLength,
        width: finalWidth,
        height: finalHeight,
        distance_unit: "in",
        weight: finalWeight,
        mass_unit: "oz"
      };

      const sRes = await fetch('https://api.goshippo.com/shipments/', {
        method: 'POST',
        headers: { 'Authorization': `ShippoToken ${SHIPPO_API_KEY}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
          address_from: senderAddress,
          address_to: toAddress,
          parcels: [parcel],
          extra: { postage_price_on_label: false },
          async: false
        })
      });

      if (!sRes.ok) {
        const errBody = await sRes.text().catch(() => '');
        await log.error("Shippo rates request failed", { status: sRes.status, response: errBody.slice(0, 500), userEmail });
        return NextResponse.json({ error: "Failed to fetch rates from carrier" }, { status: 502 });
      }

      const shipment = await sRes.json() as ShippoShipmentResponse;
      const allRates = shipment.rates || [];
      await log.info("Shipping rates retrieved", { userEmail, count: allRates.length });

      return NextResponse.json({
        rates: allRates,
        validation_warnings: validationWarnings,
        corrected_address: correctedAddress
      });
    }

    if (slug?.[0] === 'purchase') {
      if (db) {
        const limited = await isRateLimited(db, req, "purchase_label", 5, 60, true, `user:${user.id}`);
        if (limited) {
          return NextResponse.json({ error: "Too many label purchase attempts. Please wait a minute." }, { status: 429 });
        }
      }
      const SHIPPO_API_KEY = process.env.SHIPPO_API_KEY;
      if (!SHIPPO_API_KEY) return NextResponse.json({ error: "Configuration error" }, { status: 500 });

      const parsed = await parseJsonBody<Record<string, unknown>>(req);
      if (!parsed.ok) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      const body = parsed.data;

      const rate_id = typeof body?.rate_id === 'string' ? body.rate_id.trim() : '';
      const finalOrderNumber = typeof body?.order_number === 'string' ? body.order_number.trim() : '';
      const finalCustomerName = typeof body?.customer_name === 'string' ? body.customer_name.trim() : '';
      const finalStreet = typeof body?.street === 'string' ? body.street.trim() : '';
      const finalCity = typeof body?.city === 'string' ? body.city.trim() : '';
      const finalState = typeof body?.state === 'string' ? body.state.trim() : '';
      const finalZip = typeof body?.zip === 'string' ? body.zip.trim() : '';

      if (!rate_id) {
        return NextResponse.json({ error: "Missing shipping rate ID" }, { status: 400 });
      }
      if (!finalOrderNumber || !finalCustomerName) {
        return NextResponse.json({ error: "order_number and customer_name are required" }, { status: 400 });
      }

      // ATOMIC CLAIM: serialize concurrent purchases for this order before checking recentLabel
      // so two requests cannot both miss recentLabel and trigger two real-money charges.
      const lockToken = await tryClaimShipmentLock(db, finalOrderNumber, finalCustomerName);
      if (lockToken === 'LOCKED') {
        await log.warn("Concurrent label purchase in progress, rejecting", { userEmail, orderNumber: finalOrderNumber });
        return NextResponse.json({ error: "A label purchase for this order is already in progress. Please wait a moment." }, { status: 409 });
      }

      try {
        // Inside lock: check if a label was just created for this order in the last 2 minutes
        const recentLabel = await db
          .prepare("SELECT tracking_number, label_url FROM shipments WHERE order_number = ? AND customer_name = ? AND created_at > datetime('now', '-2 minutes') ORDER BY created_at DESC LIMIT 1")
          .bind(finalOrderNumber, finalCustomerName)
          .first() as { tracking_number: string; label_url: string } | null;

        if (recentLabel) {
          await log.info("Recovered recently created label to prevent duplicate charge", {
            userEmail,
            orderNumber: finalOrderNumber,
            tracking: recentLabel.tracking_number,
          });
          return NextResponse.json({
            success: true,
            tracking_number: recentLabel.tracking_number,
            label_url: recentLabel.label_url,
            recovered: true,
          });
        }

        await log.info("Purchasing shipping label", { userEmail, orderNumber: finalOrderNumber, rate_id });

        const tRes = await fetch('https://api.goshippo.com/transactions/', {
          method: 'POST',
          headers: { 'Authorization': `ShippoToken ${SHIPPO_API_KEY}`, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(25_000),
          body: JSON.stringify({ rate: rate_id, label_file_type: "PDF", async: false })
        });

        if (!tRes.ok) {
          const errText = await tRes.text().catch(() => '');
          await log.error("Shippo purchase HTTP error", { status: tRes.status, body: errText.slice(0, 500), userEmail, orderNumber: finalOrderNumber });
          return NextResponse.json({ error: "Shipping carrier rejected the purchase request" }, { status: 502 });
        }

        const transaction = await tRes.json() as ShippoTransactionResponse;

        if (transaction.status !== 'SUCCESS' || !transaction.tracking_number || !transaction.label_url) {
          await log.error("Shippo purchase failed", { transaction, userEmail, orderNumber: finalOrderNumber });
          return NextResponse.json({ error: "Failed to purchase shipping label", details: { messages: transaction.messages || [] } }, { status: 400 });
        }

        // If we got here, Shippo has CHARGED the user. Return the label even if DB fails.
        try {
          const shipmentId = crypto.randomUUID();
          await db.batch([
            db.prepare("INSERT INTO shipments (id, order_number, customer_name, street, city, state, zip, tracking_number, label_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(shipmentId, finalOrderNumber, finalCustomerName, finalStreet, finalCity, finalState, finalZip, transaction.tracking_number, transaction.label_url),
            db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'SHIPMENT_CREATED', 'Shipping label purchased', ?)")
              .bind(null, finalOrderNumber, userEmail, JSON.stringify({
                tracking_number: transaction.tracking_number,
                destination: `${finalCustomerName}, ${finalStreet}, ${finalCity}, ${finalState} ${finalZip}`,
                label_url: transaction.label_url
              })),
          ]);

          await log.info("Label purchased and recorded successfully", { userEmail, orderNumber: finalOrderNumber, tracking: transaction.tracking_number });
        } catch (dbError) {
          await log.error("Post-purchase database recording failed", {
            error: dbError instanceof Error ? dbError.message : String(dbError),
            orderNumber: finalOrderNumber,
            tracking: transaction.tracking_number,
            label: transaction.label_url
          });
        }

        return NextResponse.json({ success: true, tracking_number: transaction.tracking_number, label_url: transaction.label_url });
      } finally {
        await releaseShipmentLock(db, finalOrderNumber, finalCustomerName, lockToken);
      }
    }

    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  } catch (e: unknown) {
    return sanitizeError(e, { userEmail, slug });
  }
}
