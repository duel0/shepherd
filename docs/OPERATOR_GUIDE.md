# Operator guide

*Detailed console behaviour, moved here from the README.*

Frontend connection reliability: a global banner appears while disconnected, waiting
for data, or after 5 seconds without a tick. Freshness uses elapsed real time, so a
paused simulation remains live while server ticks arrive. Commands are not sent
until fresh ticks resume; they are never queued for replay. A connection without
ticks is closed after 10 seconds and retried after one second. Reconnecting clears
old telemetry history. Incoming proposals update the PLAN badge without switching
the open panel. Run `npm run test:web` for frontend state and freshness checks.

Operator controls: **Ctrl/Cmd+click** adds or removes a vehicle; **Shift+drag**
selects a group on the map (**Ctrl+Shift+drag** adds to it). Right-click the map
with a selection to **Return to base** or **Assign tasks**. Assignment uses free selected
vehicles and pending deliveries, with per-vehicle receipts. Return orders
interrupt current work; acceptance is distinct from completion. Escape clears
the selection. Controls require a fresh connection and never queue offline.

**Sound off/on** in the top bar enables local tones for new warning/critical
episodes and escalations. Existing alerts stay silent; bursts are coalesced and
rate-limited using wall time. Sound starts muted and needs a click to enable.

In **TASKS → Review the night**, the brief links findings to retained evidence.
Reviews autosave every five seconds and before reset to `data/reviews/` (override
with `SHEPHERD_REVIEW_DIR`). Use **Save session**, **Export JSON**, or the saved
session selector. Saved reviews remain available after restart; simulation state
and commands are not restored. An abrupt stop may lose the last unsaved updates.

Road data for the Rūdninkai–Šalčininkai–Eišiškės corridor is pre-built in `data/roads.json` from OpenStreetMap (© OpenStreetMap contributors, ODbL). To rebuild it: `npm run fetch:roads && npm run build:roads`.
