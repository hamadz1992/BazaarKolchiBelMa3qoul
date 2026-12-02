Bazaar - Delete/Refresh Freeze Repair (source patch)

Replace these files in the project with the same paths:
- src/data-events.js
- src/ProductsView.jsx
- electron/main.cjs
- main.cjs

Changes:
- Prevent duplicate data refresh notifications in Electron by using IPC as the cross-window transport and excluding the source window from IPC echo.
- In browser-only mode, ignore BroadcastChannel messages originating from this same renderer to avoid duplicate refreshes.
- Prevent overlapping product-list requests from applying out-of-order results.
- Remove explicit refresh calls after product add/edit/delete/bulk delete because the local data-change event already triggers the page refresh.

No database migrations or product/customer/sales data are changed by this patch.

Build note: npm run check and npm test passed (9 tests). Build could not be completed because Vite is missing; npm ci timed out in this environment.
