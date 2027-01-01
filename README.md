# Tomorrow's Crash

Film a junction. The page turns the traffic into moving 3D models, replays it 10,000 times with small human slips, and shows on the real video where someone is likely to get hit. Drag a speed breaker onto the road and the ghost crashes change.

Everything runs in the browser. There is no server, and your video never leaves the device. The sample clips stream from Pexels, and the recognition model (41 MB) downloads from Hugging Face the first time you use your own clip, so both need a connection.

## Run it

```
npm install
npm run dev      # http://localhost:5173
npm test         # engine tests
npm run build    # static site in dist/
```

Use Chrome or Edge. Recognition of your own clips uses WebGPU and falls back to the processor.

## How it works

1. **Recognise** (`src/vision`). D-FINE, an object detector, runs in a worker on the whole frame and on square close-ups of it.
2. **Follow** (`src/core/tracker.ts`). Boxes are linked over time, gaps behind poles are rejoined, and riders are merged with their bikes.
3. **Find the camera** (`src/core/camera.ts`). Tilt, height and zoom are solved from the sizes of people and cars, so nobody has to mark anything. "Check the camera" lets you correct it.
4. **Rebuild** (`src/core/scene.ts`). Each road user becomes a path in metres with a speed profile. Walking pace shows whether a clip is sped up.
   Recordings that cannot be right, such as two cars driving through each other, are dropped.
5. **Replay** (`src/core/sim.ts`). Every replay gives each person their own timing, pace, reaction time, drift, and sometimes a moment of inattention, often just when they should brake. People still see trouble and brake for it, and drivers keep a following distance they could stop in (Krauss, 1998). A crash is two bodies actually touching.
6. **Compare**. Replay 4,812 has the same luck with and without a speed breaker, so the difference comes from the road and not from chance.

Choosing a crash replays that one future, then undoes each slip in turn to find which ones caused it.

## What it does not claim

It shows **relative risk, not a forecast**.

- The sizes of the human slips are reasonable assumptions, not measurements from your junction. The "careless" slider scales them.
- With no slips at all, the replay must be crash free. Pairs whose recorded tracks already overlap are left out and counted on screen.
- People follow the paths they were filmed on. They brake, but do not swerve or choose another route. Traffic lights are not modelled, so someone delayed by a speed breaker may arrive on a different phase.
- The injury estimate uses the severe injury curve for pedestrians from Tefft (AAA Foundation, 2013). It is applied to cyclists and motorcyclists too, which is an approximation.
- Side swipes between vehicles going the same way, and bumps below 5 km/h, are not counted. Filmed paths are not accurate enough to judge them.
- Only the stretch of road in the picture counts.
- Pairs that crash in more than one replay out of eight with normal care are treated as a recording error and left out, since nobody crashed in the film.
- A road change can make things worse. It shifts when people arrive, and on a fast road a speed breaker can add bumps from behind. The app says so when it happens.
- Speeds depend on the camera fit. Expect errors far from the camera.

## Demo in one minute

1. Open "Replay a real junction" and let the ghosts pile up on the zebra crossing.
2. Drag a speed breaker to just before the crossing, or press "Find the best spot".
3. Point at the comparison: same luck, different road.
4. Pick a crash under "Watch a likely crash" to see which slip caused it, then switch to 3D.

Speed depends on the processor. 10,000 replays of the first clip take about 20 seconds on a slow laptop; the two busier clips take over a minute.

## Credits

Sample videos by shox on Pexels, filmed in Wrocław, credited in the app's clip menu. Detector: D-FINE small, COCO weights, ONNX export by onnx-community.

`dev/` holds the tools used to prepare samples and tune the engine. `capture.html` runs the detector on a clip and saves it. Run the rest with `npx tsx dev/<name>.ts <clip>`: `probe` prints what the engine makes of a clip, `grid` tries a road change at exact places, `trace` prints crashes step by step, `cal`, `bump` and `who` check the camera fit and single road users.
