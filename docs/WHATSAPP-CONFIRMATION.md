# WhatsApp order confirmation

When a customer places an order, the API sends them a WhatsApp message (template `confirmation_commande_v2`), in French and darija, with three buttons:

> Bonjour Sara, merci pour votre commande **CMD-8F3K2Q** chez Maison Déco.
> Articles : Tableau Visages × 1
> Total : **1 250 DH**, à payer à la livraison.
> Adresse de livraison : Casablanca — 12 rue des Fleurs, 3e étage
> Merci de confirmer votre commande.
>
> شكرا على الطلبية ديالك عند Maison Déco. عافاك أكد الطلبية …
>
> **[ Confirmer / تأكيد ]  [ Annuler / إلغاء ]  [ Modifier / تعديل ]**

- **Confirmer**: the order moves to **Confirmée** and the customer gets a thank-you message.
- **Annuler**: the order moves to **Annulée** and the customer gets an acknowledgement.
- **Modifier**: the order stays **Nouvelle**, shows **"Veut modifier — à rappeler"** in the admin, and the customer is invited to write what to change.
- **No answer after 3 h, send failed, or quote order**: the admin shows **"À rappeler"**. Filter *Commandes → Statut → À rappeler* to get the call list.

## Two ways to connect

| | **360dialog (recommended)** | **Meta direct** |
|---|---|---|
| Keeps +212 665-202495 in the WhatsApp Business app on the phone | ✅ ("coexistence") | ❌ the number becomes API-only |
| Server variables | `D360_API_KEY`, `WHATSAPP_WEBHOOK_SECRET` | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` |
| Cost | 360dialog monthly fee + Meta message price | Meta message price only |

The code chooses 360dialog as soon as `D360_API_KEY` is set (or force it with `WHATSAPP_PROVIDER=360dialog|meta`).

## Setup with 360dialog (coexistence)

1. **Phone:** WhatsApp Business app **2.24.17 or newer**. The account must have been active for at least 7 days.
2. **Meta:** add a **payment method** in WhatsApp Manager (business-initiated messages are billed). ⚠ Do **not** add the number by hand in WhatsApp Manager → "Add phone number": Meta would move it to the API instead of coexistence.
3. **360dialog:** sign up, then *Add channel* → *Yes, Business App* → scan the QR code from the app (*Settings → Linked devices*). Optional: chat history sync.
4. **360dialog:** create an **API key** for the number.
5. **Server** (`/srv/maisondeco/backend/.env`):
   ```
   D360_API_KEY=...
   WHATSAPP_WEBHOOK_SECRET=<long random string>
   WHATSAPP_TEMPLATE_CONFIRM=confirmation_commande_v2
   WHATSAPP_TEMPLATE_LANGS=fr
   ```
   Then `pm2 reload maisondeco-api --update-env`. The boot log prints `WhatsApp : confirmation des commandes activée (360dialog).`
6. **Register the webhook and submit the template** (from `/srv/maisondeco/backend`):
   ```
   node scripts/whatsapp-setup.mjs webhook
   node scripts/whatsapp-setup.mjs template
   node scripts/whatsapp-setup.mjs status      # wait for APPROVED
   node scripts/whatsapp-setup.mjs test 06XXXXXXXX
   ```
7. **Keep coexistence alive:** open the WhatsApp Business app at least once every **13 days**, and don't uninstall it.

360dialog doesn't sign webhooks: it sends back the `x-maisondeco-secret` header registered in step 6, and any call without it is refused (401). Coexistence also sends the messages you type in the app (`smb_message_echoes`) and history syncs; the server acknowledges and ignores them.

## Setup with Meta direct (number reserved for the API)

The steps below are for this route. For 360dialog, follow the section above instead.
- A second tap on an order that is already confirmed or cancelled changes nothing. The customer is told the current status.
- **Quote orders** (price on request / custom size) are **not** sent automatically: there is no price to confirm yet. After calling, use **"Envoyer la confirmation WhatsApp"** in the order detail.
- With the WhatsApp variables empty, everything works exactly as before.

## Files

| File | Role |
|---|---|
| `backend/src/lib/whatsapp.js` | Cloud API client, phone normalisation (06… → 2126…), signature check, reply texts |
| `backend/src/routes/whatsapp.js` | Webhook: Meta verification (GET), button taps + delivery statuses (POST) |
| `backend/src/routes/orders.js` | Sends the template after each new order; `POST /api/admin/orders/:ref/whatsapp` to resend |
| `frontend/src/app/(admin)/admin/commandes/page.tsx` | WhatsApp status per order, "À rappeler" badge + filter, resend button |

## One-time setup in Meta (about 1 hour, plus business verification)

1. **Meta Business account**: business.facebook.com, preferably verified (needed to go beyond 250 conversations/day and to show the business name).
2. **Developer app**: developers.facebook.com → *Create app* → type *Business* → add the **WhatsApp** product.
3. **Phone number**: *WhatsApp → API Setup → Add phone number*.
   ⚠ This number can no longer be used in the regular WhatsApp app on a phone. Use a new SIM, or move the current number knowing the client will then reply from WhatsApp Business Manager / a third-party inbox.
   Copy the **Phone number ID** (`WHATSAPP_PHONE_NUMBER_ID`) and the **WhatsApp Business Account ID** (`WHATSAPP_BUSINESS_ACCOUNT_ID`), both shown on API Setup.
   Add a **payment method** in WhatsApp Manager: business-initiated messages are billed.
4. **Permanent token**: *Business settings → System users → Add* (Admin) → *Generate token* for the app, permissions `whatsapp_business_messaging` + `whatsapp_business_management`, expiry **never**. This goes in `WHATSAPP_TOKEN`.
   (The temporary token shown on API Setup expires after 24 h. Use it for testing only.)
5. **App secret**: *App settings → Basic → App secret*, which goes in `WHATSAPP_APP_SECRET`.
6. **Webhook URL** (in the app dashboard, *WhatsApp → Configuration → Webhook*), once the server variables below are set and the API restarted:
   - Callback URL: `https://maisondeco.ma/api/webhooks/whatsapp`
   - Verify token: the value of `WHATSAPP_VERIFY_TOKEN`
   - Click **Verify and save**, then subscribe to the **messages** field.
7. **Script** (from `/srv/maisondeco/backend`): subscribes the app to the number, submits the template, checks it, sends a test.
   ```
   node scripts/whatsapp-setup.mjs webhook
   node scripts/whatsapp-setup.mjs template
   node scripts/whatsapp-setup.mjs status      # wait for APPROVED
   node scripts/whatsapp-setup.mjs test 06XXXXXXXX
   ```
   The template (category Utility, French + darija, three quick-reply buttons) is defined in `TEMPLATE_BODY` of that script. Optional: add an **English** translation in WhatsApp Manager, then set `WHATSAPP_TEMPLATE_LANGS=fr,en`.

## Server variables (`/srv/maisondeco/backend/.env`)

```
WHATSAPP_TOKEN=EAAG...
WHATSAPP_PHONE_NUMBER_ID=1234567890
WHATSAPP_BUSINESS_ACCOUNT_ID=9876543210
WHATSAPP_APP_SECRET=abcdef...
WHATSAPP_VERIFY_TOKEN=some-long-random-string
WHATSAPP_TEMPLATE_CONFIRM=confirmation_commande_v2
WHATSAPP_TEMPLATE_LANGS=fr
```

Restart the API (`pm2 restart` / `deploy.sh`). The boot log prints `WhatsApp : confirmation des commandes activée.`

## Test

Place a real order on the site with your own phone number. You should receive the message within seconds. Tap **Confirmer**, and the admin shows the order as *Confirmée — par le client (WhatsApp)*.

## Cost

Meta bills each **utility template** sent (the confirmation). The thank-you reply after a tap is free (it's inside the 24 h window the customer opened). Check the current Morocco rate on Meta's WhatsApp pricing page; for a few hundred orders a month it's a small monthly amount.

## Troubleshooting

| Symptom in the admin | Cause |
|---|---|
| "WhatsApp non configuré" | `WHATSAPP_TOKEN` or `WHATSAPP_PHONE_NUMBER_ID` empty on the server |
| "WhatsApp en échec", error `132001` | Template name or language doesn't match an **approved** template |
| Error `190` | Token expired (temporary token used) |
| Error `131026` | Number not on WhatsApp, or the customer can't receive messages |
| Message received but the tap does nothing | Webhook not subscribed to `messages`, or `WHATSAPP_APP_SECRET` wrong (the API answers 401) |
| Number "non valide pour WhatsApp" | The phone typed at checkout isn't a mobile; fix it by phone, then resend |
