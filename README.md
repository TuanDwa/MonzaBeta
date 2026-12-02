# F1 Racing Game

A dedicated 3D Formula 1 Grand Prix simulator built with **Three.js**, **TypeScript**, **Web Audio API**, and **Vite** at **Autodromo Nazionale Monza**.

## Project & Data Isolation

This project lives in its own standalone directory (`F1 Racing Game`) so its source files, 3D assets, server ports, and saved browser data never conflict with any other games or projects:

- **Dedicated Dev Port**: `http://localhost:5177` (`strictPort: false` fallback if busy)
- **Dedicated Preview Port**: `http://localhost:4177`
- **Isolated Storage Namespace**: Every `localStorage` entry uses the `f1_racing_game_` prefix:
  - `f1_racing_game_settings_v1` — Car livery, tire compound, race laps, AI count, AI difficulty, gearbox, audio, ghost, and racing line preferences.
  - `f1_racing_game_race_history_v1` — Persistent archive of completed Solo and AI Grand Prix races, lap times, and full classification standings.
  - `f1_racing_game_extra_distance_m_v1` — Cumulative practice/unfinished session distance driven.
  - `f1_racing_game_ghost_monza_v1` — Personal best Ghost Car telemetry frames.

---

## Key Features

1. **Main Menu & Broadcast UI**:
   - **Start Race**: Multi-lap Solo Race / Time Attack with holographic Personal Best Ghost Car.
   - **AI Race**: Standing-grid Grand Prix with 5-red-lights gantry launch against `1–9` autonomous F1 rivals across **Easy**, **Normal**, **Hard**, and **Expert** difficulties.
   - **Race History**: Inspect all completed races, open detailed lap-by-lap splits and full driver standings, or clear race history via a confirmation dialog.
   - **Personal Records**: Tracks **Fastest Lap**, **Best Race Result**, **Total Races Completed**, **Total Distance Driven**, **Average Finishing Position**, and per-circuit Monza records.
   - **Settings**: Customize real 3D F1 chassis (`Mercedes W11 (2020)`, `McLaren MCL39 (2025)`, `Red Bull RB19 (2023)`, `Ferrari SF-24 (2024)` — all normalized to identical `5.48m` scale with authentic `CAR_PRESETS` physics), starting Pirelli compound (`Soft`, `Medium`, `Hard`), race length (`1–15` laps), transmission, V6 hybrid audio, Ghost Car, and Dynamic 3D Racing Line.

2. **Intelligent AI Opponents (`src/ai/AIRacer.ts`)**:
   - Driven by the same 120Hz `stepVehiclePhysics` model as the player.
   - Tracks the minimum-curvature racing line, anticipates corner braking zones, opens DRS on straights, slipstreams and overtakes slower traffic when a lane is clear, defends the inside line when challenged, and features distinct **Aggressive**, **Balanced**, and **Defensive** driving styles.

3. **Car-to-Car Contact & Collision Physics (`src/physics/CarCollision.ts`)**:
   - 120Hz 2D Oriented Bounding Box (4-axis SAT) physical contact between all cars.
   - Two-pass positional depenetration prevents cars from passing through or getting stuck inside one another.
   - Applies speed/angle-based momentum transfer, kinetic speed scrub, contact-lever yaw instability, and synthesized carbon/tire impact audio.

---

## Installation & Running

### Prerequisites
- **Node.js** 18+ and **npm**

### 1. Install Dependencies
```bash
cd "F1 Racing Game"
npm install
```

### 2. Start Development Server
```bash
npm run dev
```
Open **http://localhost:5177/** in your browser.

### 3. Production Type-Check & Build
```bash
npm run build
npm run preview
```

---

## Driving Controls

| Key | Action |
| :--- | :--- |
| `W` / `Up Arrow` | Throttle |
| `S` / `Down Arrow` | Brake / Reverse |
| `A` / `D` or `Left` / `Right` | Steer |
| `Space` / `Shift` | Activate DRS (in green DRS zones) |
| `C` | Cycle Camera (`Chase`, `T-Cam`, `Cockpit`) |
| `M` | Toggle Automatic / Manual 8-Speed Gearbox (`Q` / `E` to shift) |
| `1` / `2` / `3` | Switch Tire Compound (`Soft` / `Medium` / `Hard`) |
| `V` / `G` / `L` | Toggle V6 Engine Sound / Ghost Car / 3D Racing Line |
| `R` | Restart Current Session |
| `Esc` | Pause Menu / Back to Main Menu |

---

## Project Structure

- `src/main.ts` — Core 120Hz fixed-timestep game loop, standing grid gantry countdown, live standings, and race completion persistence.
- `src/physics/VehiclePhysics.ts` & `TireModel.ts` — High-downforce F1 aero, friction circle, 56% front brake bias, and Pirelli compound thermal/wear simulation.
- `src/physics/CarCollision.ts` — 2D OBB SAT car-to-car collision detection and impulse solver.
- `src/ai/AIRacer.ts` — Autonomous AI racing opponents, overtaking, defense, and difficulty profiles.
- `src/storage/RaceStorage.ts` — Isolated `f1_racing_game_` persistent `localStorage` manager and corrupt-data sanitizer.
- `src/ui/MenuSystem.ts` & `TelemetryHUD.ts` — Main Menu, AI Setup, Race History, Personal Records, Settings, and broadcast HUD.
- `src/track/` — Autodromo Nazionale Monza GP circuit builder, FIA open-runoff track limits, and dynamic 3D chevron racing line.
