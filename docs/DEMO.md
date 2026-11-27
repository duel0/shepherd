# SHEPHERD Live Demo Script (03:10 Crisis)

## Setup (Two Screens)

1. Start everything with one command:
   ```bash
   npm run dev
   ```
2. Open **two browser windows**:
   - **Main / Presenter Screen:** SHEPHERD Operator Console at http://localhost:5173
   - **Second Screen / Exercise Control ("Red Cell"):** Injector Engine at http://localhost:5174
3. Verify the green status dot in the top-right corner of both windows and check that speed is `1×` (or `❚❚` paused before starting) and authority is `ASK ALL`.

> **Key rule for stepping:** Press `⏭` in the top bar **once per scripted event**. It jumps to 20 seconds before the next scripted event and runs the planner **once** at the end of the jump.

---

## Run-of-Show

### 02:50 — Baseline (Hook)
- **Who clicks:** Nobody yet (let vehicles move on the map, or click `3D` / tilt if showing terrain).
- **What to say:**
  > "One operator at FSP Rūdninkai is managing a mixed fleet—ground resupply robots (`ROVER-1` to `6`), scout drones (`HAWK-1` to `4`), radio relays (`RELAY-1`, `2`), and river boats (`SKIFF-1`, `2`)—running night resupply along a 40 km corridor in Lithuania. Everything is green."

### 03:10 — Beat 1: Battery Cell Failure (`ROVER-3`)
- **Who clicks:** Operator presses `⏭` once (jumps to ~03:09:40; at 03:10 `ROVER-3` drops to 18%).
- **What appears on screen:**
  - `EVENT LOG` flags `ROVER-3` battery fault (18%).
  - `PLAN` tab shows a pending proposal: **ROVER-3 home, ROVER-5 takes the ammo** (with `PROBLEM / WHY / SOLUTION`, alternatives considered, and solve time in ms).
- **What to say:**
  > "At 03:10, `ROVER-3` loses a battery pack halfway to 2nd Company. SHEPHERD detects it cannot finish the delivery and still make it home, and proposes a two-step plan: bring `ROVER-3` back before it runs flat, and dispatch spare `ROVER-5` from base with the ammo."
- **Who clicks:** Operator clicks **`✓ YES, DO IT`** on the `ROVER-3` issue card.

### 03:13 — Beat 2: Border Jamming Cuts Comms (`EW-1`)
- **Who clicks:** Operator presses `⏭` once (jumps to ~03:12:40; at 03:13 jamming zone `EW-1` activates near Šalčininkai).
- **What appears on screen:**
  - Red jamming zone `EW-1` pulses on the map; `ROVER-2` and `ROVER-4` lose link, turn `NO CONTACT` / `UNKNOWN`, and freeze at their last known position (they hold position onboard).
  - `PLAN` tab proposes: **HAWK-2 becomes a relay** (moves off routine patrol to bridge the radio link).
- **What to say:**
  > "At 03:13, GNSS and radio jamming activates along the border. `ROVER-2` and `ROVER-4` drop off the net and hold safely on their own. Notice SHEPHERD only sees their last known positions—never hidden ground truth. To restore contact, it proposes pulling scout drone `HAWK-2` onto relay orbit."
- **Who clicks:** Operator clicks **`✓ YES, DO IT`** on the `HAWK-2` relay card.

### 03:17 — Beat 3: Urgent P1 Medical Request + Human Route Override
- **Who clicks:** Operator presses `⏭` once (jumps to ~03:16:40; at 03:17 `PLT3-2` requests 120 kg of blood products and C-UAS drone batteries, priority `P1`).
- **What appears on screen:**
  - `PLAN` tab proposes: **ROVER-6 delivers, before the deadline** (fastest route).
- **What to say (before overriding):**
  > "At 03:17, 2nd Platoon / 3rd Company sends a life-critical P1 request for blood products and counter-drone batteries. SHEPHERD assigns `ROVER-6` on the fastest route."
- **The route override (human-in-the-loop moment):**
  - **Who clicks:** Operator clicks **`✗ NO ▾`** → **`Prefer another route (soft preference)`**.
  - **What to say:**
    > "Suppose the operator knows that northern road is under enemy observation. Rather than just vetoing, she tells SHEPHERD to prefer another route. That becomes a persistent constraint under `YOUR CONSTRAINTS`, and SHEPHERD re-plans around her judgment in milliseconds—showing the new route and exact time cost."
  - **Who clicks:** Operator reviews the re-planned route and clicks **`✓ YES, DO IT`**.

### 03:20+ — Resolution & Live Fault Injection (Optional)
- **Who clicks:**
  - Operator switches speed to **`30×`** or **`60×`** in the top bar to watch `HAWK-2` restore contact and `ROVER-5` / `ROVER-6` complete deliveries, then opens **`TASKS`** and **`MONITOR`** to show completion and command receipts.
  - On the **Injector Engine (`:5174`)**, the presenter/judge can select a vehicle to inject a fault (`DRIVE FAIL`, `RADIO FAIL`, `BATTERY`), click **`≋ JAM`** on the map, click **`✚ REQUEST`** on a unit, or fire a preset (`Swarm battery failure`, `Front-wide blackout`, `Mass casualty`).
- **What to say:**
  > "On the second screen, exercise control sees ground truth—where vehicles actually are while the operator is blind—and can inject any fault live. SHEPHERD adapts around the operator's constraints without ever acting without approval."

---

## Fallbacks If Something Breaks

| Problem | Recovery |
|---|---|
| Out of sync / missed a beat | Click **`↺`** (Restart scenario) in the top bar (or in the Injector Engine), confirm, and press `⏭` once per event to jump cleanly back. |
| Scripted event didn't fire on cue | On the Injector Engine (`:5174`), open the **`SCENARIO`** tab and click **`FIRE NOW`** on the next un-fired event. |
| Planner status shows **`ERROR`** or times out (> 5 s) | Open the **`MONITOR`** tab in SHEPHERD and click **`Restart decision engine`**. Existing decision history and constraints are preserved. |
| Connection banner (`stale` / `reconnecting`) appears | Wait 10 s for automatic reconnect or press `F5` to reload the browser tab. The server keeps simulation state in memory and re-syncs immediately. |
| Server crashed or unresponsive | Restart `npm run dev` in the terminal and reload `:5173` and `:5174`. |
| Hardware / projector / browser failure | Switch to the pre-recorded backup demo video. |
