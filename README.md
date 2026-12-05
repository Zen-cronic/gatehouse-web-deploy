# Gatehouse Tickets

Click-through of the live demo, with the API endpoint behind each step: [CLICK-THROUGH.md](CLICK-THROUGH.md). The API itself, the graded submission, is https://github.com/Zen-cronic/gatehouse.


Browse Toronto events in Poster or Calendar view, reserve admission, confirm a test payment and reopen a ticket at the door. Hosts can manage events, teams, attendees, check-in, refunds and webhook subscriptions from the same site.

## Run the preview

Use Node.js 24 and a dedicated Gatehouse API listening on loopback port 18481. The web server uses port 18480 and stores its local session database in the ignored private directory. The runtime uses built-in Node modules.

```sh
npm start
```

Open [Poster](http://127.0.0.1:18480/?look=poster#/) or [Calendar](http://127.0.0.1:18480/?look=calendar#/). A booking through either view appears in the same wallet. Use **Try as owner** or **Try as staff** in the host workspace to explore with synthetic accounts. Test payments do not charge a card.

## Seed and test

`npm run seed` previews the catalog against the dedicated API. To publish missing entries to its catalog organization, supply the local catalog owner credential in the process environment and run `npm run seed -- --apply`. The seed command prints its plan and retains the identifiers of existing events.

`npm test` runs offline unit and server regressions. The browser journey scripts cover attendee booking, host operations, teams and recovery on the local preview. They use an existing Playwright installation and Chromium. Set `PLAYWRIGHT_MODULE` and `PREVIEW_CHROMIUM` if those are supplied separately. Browser journeys can write synthetic records. Rendered previews and recordings stay local.

## Implementation

The Node server serves the attendee and host interface and forwards permitted operations to the dedicated API. The session store holds upstream credentials server-side. The client ships its fonts and event artwork locally. The separately maintained API provides inventory, payment processing, authorization and durable purchase records.
