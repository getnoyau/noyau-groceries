# Courses — plugin Noyau

Groceries plugin for [Noyau](https://github.com/getnoyau): weekly menus, a shopping list shared by the household and the paired phone app, recipes imported from a link, and dated prices from public store sources.

## Features

- Menus of the week from a built-in recipe book (diet, allergens and excluded ingredients respected), personal recipes, favourites.
- Shopping list built from the menus, extras and pantry; check items off in the shop, share the list as text.
- Household: the owner picks the accounts of the household in Noyau's share dialog; everyone edits the same list. Someone who leaves keeps a copy.
- Phone app: once the device is paired in Noyau (« Mon compte »), the app reads and syncs the list through `/api/mobile/groceries`.
- Recipe import from a page or a recipe video (YouTube, TikTok, Instagram): queued, worked through in the background, then reviewed before saving.
- Prices: Carrefour shelf pages, E.Leclerc digital catalogues and Open Prices (Open Food Facts), each with its source, date and place. Nothing is estimated and no order is ever placed: checkout prepares a list to transfer by hand.
- Works offline: the page, the list and the last prices are kept on the device; every edit made offline is sent when the network is back and replayed on the current list.

## Permissions

| Permission | Why |
| --- | --- |
| `storage:shared`, `storage:large` | Household lists, imported recipes and the price book are kept for the whole instance (households span accounts) |
| `network:*`, store hosts | Open Prices API, store leaflets, social posts of recipe links; product links open only on the stores' own sites |
| `web:read` | Store shelf pages and recipe pages, read by Noyau with robots.txt honoured and reads paced |
| `web:capture` | E.Leclerc catalogue pages, whose prices only load inside the page; only the two catalogue API answers are kept |
| `media:thumbnail` | Small pictures of catalogue products and imported recipes |
| `media:video` | Title, description and captions of a recipe video |
| `ai:complete` | Maps an imported recipe onto the ingredient catalogue |
| `schedules` | Price refresh (every 6 h) and the recipe import queue (every 15 min, started at once when a link is added) |
| `devices` | The paired phone app reads and syncs the list |
| `sharing` | Noyau's share dialog for the household |
| `notifications` | Meal reminders |

## Settings

- `postcodes`: departments of the stores to read on Open Prices (`75,92`); empty means the whole country.

## Install

Administration → Plugins → Catalogue → **Courses**. It can also be installed from this repository's Git URL. Data of the former built-in module is imported on first start.

## Develop

```sh
npm install
npm run build      # ui-src/ → ui/app.js, ui/app.css (committed)
npm run validate   # manifest check
npm test
```

`server.js` runs in Noyau's isolated plugin process; `ui/index.html` is the frame view, which talks to Noyau only through the `noyau:*` postMessage bridge (`ui-src/bridge.js`). Long work runs in the `prices` and `imports` background tasks, never in a page request.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
