import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from "@/utils/session";
import { log } from "@/utils/logger";
import { isRateLimited } from "@/utils/rateLimiter";
import { sanitizeError as sharedSanitizeError } from "@/utils/sanitizeError";

export const runtime = 'edge';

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

// Atomic claim to serialize concurrent label purchases for the same order.
// A UUID lock_token guarantees only the lock owner releases its own lock.
async function tryClaimShipmentLock(db: D1Database, order: string, customer: string): Promise<string | null> {
  const token = crypto.randomUUID();
  const insert = "INSERT INTO shipment_locks (order_number, customer_name, lock_token) VALUES (?, ?, ?)";
  try {
    await db.prepare(insert).bind(order, customer, token).run();
    return token;
  } catch {
    try {
      await db
        .prepare("DELETE FROM shipment_locks WHERE order_number = ? AND customer_name = ? AND created_at < datetime('now', '-90 seconds')")
        .bind(order, customer)
        .run();
      await db.prepare(insert).bind(order, customer, token).run();
      return token;
    } catch {
      return null;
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

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const db = (process.env as unknown as { DB: D1Database }).DB;

  if (slug?.[0] === 'status') {
    const orderNumber = searchParams.get('order_number');
    const customerName = searchParams.get('customer_name');
    if (!orderNumber) return NextResponse.json({ error: "Missing order_number" }, { status: 400 });

    try {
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
    } catch (e: unknown) {
      return sanitizeError(e, { user: user.email, orderNumber, customerName });
    }
  }

  try {
    const results = await db.prepare("SELECT * FROM shipments ORDER BY created_at DESC LIMIT 100").all();
    return NextResponse.json(results.results);
  } catch (e: unknown) { return sanitizeError(e, { user: user.email }); }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const db = (process.env as unknown as { DB: D1Database }).DB;

  // H5: purchasing a label spends real money — require a live account, not a stale JWT.
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userEmail = user.email;

  if (slug?.[0] === 'rates') {
    if (db) {
      const limited = await isRateLimited(db, req, "fetch_rates", 10, 60); // 10 rate fetches per 60s
      if (limited) {
        return NextResponse.json({ error: "Too many rate requests. Please wait a minute." }, { status: 429 });
      }
    }
    const SHIPPO_API_KEY = process.env.SHIPPO_API_KEY;
    if (!SHIPPO_API_KEY) {
      await log.error("Shippo API Key missing", { user: userEmail });
      return NextResponse.json({ error: "Configuration error" }, { status: 500 });
    }

    try {
      const body = await req.json();
      const customer_name = typeof body?.customer_name === 'string' ? body.customer_name.trim() : '';
      const street = typeof body?.street === 'string' ? body.street.trim() : '';
      const city = typeof body?.city === 'string' ? body.city.trim() : '';
      const state = typeof body?.state === 'string' ? body.state.trim().toUpperCase() : '';
      const zip = typeof body?.zip === 'string' ? body.zip.trim() : '';

      if (!street || !city || !state || !zip) {
        return NextResponse.json({ error: "Street, city, state, and ZIP are required" }, { status: 400 });
      }

      const finalWeight = body?.weight || "7";
      const finalLength = body?.length || "12";
      const finalWidth = body?.width || "11";
      const finalHeight = body?.height || "2";

      await log.info("Fetching shipping rates", { user: userEmail, customer: customer_name, zip });

      let senderAddress: Record<string, string> = {
        name: "Print Frenzy",
        street1: "123 Main St",
        city: "Creston",
        state: "IA",
        zip: "50801",
        country: "US",
        email: "curtis@printfrenzy.dev",
        phone: "6415551234",
      };
      if (process.env.SHIPPO_SENDER_ADDRESS_JSON) {
        try {
          senderAddress = JSON.parse(process.env.SHIPPO_SENDER_ADDRESS_JSON) as Record<string, string>;
        } catch (parseErr) {
          await log.error("Invalid SHIPPO_SENDER_ADDRESS_JSON", {
            user: userEmail,
            error: parseErr instanceof Error ? parseErr.message : String(parseErr),
          });
          return NextResponse.json({ error: "Shipping configuration error" }, { status: 500 });
        }
      }

      if (!senderAddress.email) senderAddress.email = "curtis@printfrenzy.dev";
      if (!senderAddress.phone) senderAddress.phone = "6415551234";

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
              await log.warn("Address validation failed", { user: userEmail, address: { street, city, state, zip }, messages });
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
          user: userEmail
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
        await log.error("Shippo rates request failed", { status: sRes.status, response: errBody.slice(0, 500), user: userEmail });
        return NextResponse.json({ error: "Failed to fetch rates from carrier" }, { status: 502 });
      }

      const shipment = await sRes.json() as ShippoShipmentResponse;
      const allRates = shipment.rates || [];
      await log.info("Shipping rates retrieved", { user: userEmail, count: allRates.length });

      return NextResponse.json({
        rates: allRates,
        validation_warnings: validationWarnings,
        corrected_address: correctedAddress
      });
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail }); }
  }

  if (slug?.[0] === 'purchase') {
    if (db) {
      const limited = await isRateLimited(db, req, "purchase_label", 5, 60, true); // 5 label purchases per 60s, fail-closed
      if (limited) {
        return NextResponse.json({ error: "Too many label purchase attempts. Please wait a minute." }, { status: 429 });
      }
    }
    const SHIPPO_API_KEY = process.env.SHIPPO_API_KEY;
    if (!SHIPPO_API_KEY) return NextResponse.json({ error: "Configuration error" }, { status: 500 });

    try {
      const body = await req.json();
      const rate_id = typeof body?.rate_id === 'string' ? body.rate_id.trim() : '';
      if (!rate_id) {
        return NextResponse.json({ error: "Missing shipping rate ID" }, { status: 400 });
      }

      const finalOrderNumber = typeof body?.order_number === 'string' && body.order_number.trim() ? body.order_number.trim() : 'MANUAL';
      const finalCustomerName = typeof body?.customer_name === 'string' && body.customer_name.trim() ? body.customer_name.trim() : 'UNKNOWN';
      const finalStreet = typeof body?.street === 'string' ? body.street.trim() : '';
      const finalCity = typeof body?.city === 'string' ? body.city.trim() : '';
      const finalState = typeof body?.state === 'string' ? body.state.trim() : '';
      const finalZip = typeof body?.zip === 'string' ? body.zip.trim() : '';

      // PREVENT DUPLICATES: Check if a label was just created for this order in the last 2 minutes
      try {
        const recentLabel = await db.prepare("SELECT tracking_number, label_url FROM shipments WHERE order_number = ? AND customer_name = ? AND created_at > datetime('now', '-2 minutes') ORDER BY created_at DESC LIMIT 1")
          .bind(finalOrderNumber, finalCustomerName).first() as { tracking_number: string; label_url: string } | null;

        if (recentLabel) {
          await log.info("Recovered recently created label to prevent duplicate charge", { user: userEmail, order: finalOrderNumber, tracking: recentLabel.tracking_number });
          return NextResponse.json({ success: true, tracking_number: recentLabel.tracking_number, label_url: recentLabel.label_url, recovered: true });
        }
      } catch (e) {
        await log.warn("Duplicate label check failed, proceeding anyway", { user: userEmail, order: finalOrderNumber, error: e instanceof Error ? e.message : String(e) });
      }

      // ATOMIC CLAIM: serialize concurrent purchases for this order so a double-submit
      // cannot trigger two real-money charges.
      const lockToken = await tryClaimShipmentLock(db, finalOrderNumber, finalCustomerName);
      if (!lockToken) {
        await log.warn("Concurrent label purchase in progress, rejecting", { user: userEmail, order: finalOrderNumber });
        return NextResponse.json({ error: "A label purchase for this order is already in progress. Please wait a moment." }, { status: 409 });
      }

      try {
        await log.info("Purchasing shipping label", { user: userEmail, order: finalOrderNumber, rate_id });

        const tRes = await fetch('https://api.goshippo.com/transactions/', {
          method: 'POST',
          headers: { 'Authorization': `ShippoToken ${SHIPPO_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ rate: rate_id, label_file_type: "PDF", async: false })
        });

        if (!tRes.ok) {
          const errText = await tRes.text().catch(() => '');
          await log.error("Shippo purchase HTTP error", { status: tRes.status, body: errText.slice(0, 500), user: userEmail, order: finalOrderNumber });
          return NextResponse.json({ error: "Shipping carrier rejected the purchase request" }, { status: 502 });
        }

        const transaction = await tRes.json() as ShippoTransactionResponse;

        if (transaction.status !== 'SUCCESS' || !transaction.tracking_number || !transaction.label_url) {
          await log.error("Shippo purchase failed", { transaction, user: userEmail, order: finalOrderNumber });
          return NextResponse.json({ error: "Failed to purchase shipping label", details: { messages: transaction.messages || [] } }, { status: 400 });
        }

        // If we got here, Shippo has CHARGED the user. Return the label even if DB fails.
        try {
          const shipmentId = crypto.randomUUID();
          await db.prepare("INSERT INTO shipments (id, order_number, customer_name, street, city, state, zip, tracking_number, label_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(shipmentId, finalOrderNumber, finalCustomerName, finalStreet, finalCity, finalState, finalZip, transaction.tracking_number, transaction.label_url).run();

          await db.prepare("INSERT INTO audit_logs (order_id, order_number, user_email, action_type, action, details) VALUES (?, ?, ?, 'SHIPMENT_CREATED', 'Shipping label purchased', ?)")
            .bind(null, finalOrderNumber, userEmail, JSON.stringify({
              tracking_number: transaction.tracking_number,
              destination: `${finalCustomerName}, ${finalStreet}, ${finalCity}, ${finalState} ${finalZip}`,
              label_url: transaction.label_url
            })).run();

          await log.info("Label purchased and recorded successfully", { user: userEmail, order: finalOrderNumber, tracking: transaction.tracking_number });
        } catch (dbError) {
          await log.error("Post-purchase database recording failed", {
            error: dbError instanceof Error ? dbError.message : String(dbError),
            order: finalOrderNumber,
            tracking: transaction.tracking_number,
            label: transaction.label_url
          });
        }

        return NextResponse.json({ success: true, tracking_number: transaction.tracking_number, label_url: transaction.label_url });
      } finally {
        await releaseShipmentLock(db, finalOrderNumber, finalCustomerName, lockToken);
      }
    } catch (e: unknown) { return sanitizeError(e, { user: userEmail }); }
  }

  return NextResponse.json({ error: "Not Found" }, { status: 404 });
}

