# InfinPush

Self-hosted web push notification platform. One server runs the dashboard and serves the SDK for any number of websites, yours or your clients'.

- **Multiple websites**: each has its own subscribers, VAPID keys, install code and API key
- **Opt-in prompt**: branded box or browser prompt, with delay and re-ask settings
- **Notifications**: title, message, link, icon, large image, two buttons, send now or schedule
- **Targeting**: tags set from the page, segments by tag, device, browser, OS and subscription age
- **Tracking**: sent, delivered, clicks and click rate per notification, UTM parameters on links
- **Welcome notification** on subscribe, automatic clean-up of expired subscriptions
- **REST API** to send from your backend, CMS or automation tools

## Run

Requires Node.js 22.13 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000 and create the first account. Sign-up closes after that account unless `ALLOW_SIGNUP=true`.

Settings are environment variables, listed in `.env.example`. With Docker:

```bash
docker build -t infinpush .
docker run -d -p 3000:3000 -v infinpush-data:/data -e PUBLIC_URL=https://push.example.com infinpush
```

## Deploying

- The server must be reachable over **HTTPS** (for example `https://push.yourdomain.com`), behind a reverse proxy such as Caddy or nginx, or on a host like Render, Railway or Fly.io.
- Data lives in a SQLite file in `DATA_DIR`. Use a persistent disk and back it up. This rules out serverless hosts without a disk, such as Vercel.
- Set `PUBLIC_URL` to the public address.

## Adding push to a website

1. In the dashboard, add the website and open **Setup & settings**.
2. Upload `infinpush-sw.js` (downloadable there) to the root of the website. Browsers require the service worker to be served from the website's own domain.
3. Paste the script tag before `</head>` on every page.

The website must use HTTPS. If it already has a service worker, add the `importScripts(...)` line to that file and set its path under settings.

### JavaScript API

```js
InfinPush.addTags(['sports']);
InfinPush.removeTags(['sports']);
InfinPush.showPrompt();
InfinPush.subscribe();
InfinPush.unsubscribe();
InfinPush.isSubscribed().then(console.log);
```

### REST API

```bash
curl -X POST https://push.example.com/api/v1/notifications \
  -H "Authorization: Bearer ipk_..." \
  -H "Content-Type: application/json" \
  -d '{"title":"Hello","body":"From the API","url":"https://example.com/"}'
```

Optional fields: `icon`, `image`, `actions` (`[{title, url}]`), `scheduleAt` (ISO time), `ttl` (seconds), `requireInteraction`, `target` (`{"type":"segment","segmentId":1}` or `{"type":"rules","rules":{"tags":["news"]}}`).

`GET /api/v1/notifications/:id` returns status and counts. `GET /api/v1/subscribers/count` returns the active subscriber count.

## Browser support

Chrome, Edge, Firefox, Opera and Samsung Internet on desktop and Android; Safari 16+ on macOS. On iPhone and iPad, web push works only after the visitor adds the website to the Home Screen (iOS 16.4+).

## Tests

```bash
npm test
```
