# Progress — Android boss-alarm wave scheduling + 45-alarm cap

- [x] `alarmScheduler.js`: MAX_ALARMS 150 → 45 (Samsung ~50 per-app exact-alarm cap)
- [x] `desiredFromBosses()`: wave-bucket boss spawns by 5s-rounded alert timestamp (20h horizon)
  - [x] Deterministic id `hashId('bwave:'+bucketMs)`
  - [x] Single-boss vs multi-boss ("+N-1 more") title/body
  - [x] Cap at MAX_ALARMS (nearest first)
- [x] `resync()`: use `await LN.getPending()` as source-of-truth
  - [x] Cancel armed IDs not in desired set (or with content drift vs RECORD_KEY)
  - [x] Schedule desired IDs missing from getPending()
  - [x] RECORD_KEY now only compares channel/title/body for drift detection
- [x] Syntax check: `node --check web/alarmScheduler.js` (pass)
- [x] Build: `npm run build:web` → `npx cap sync android` → `gradlew assembleRelease`
  - [x] Verified new code present in `android/app/src/main/assets/public/alarmScheduler.js`
  - [x] JDK 21 (JDownloader-2 JRE) via JAVA_HOME; BUILD SUCCESSFUL (27s)
- [x] APK produced: `android/app/build/outputs/apk/release/app-release.apk` (5.51 MB, 12/1 8:09 AM)

STATUS: DONE. Next (user): install the new APK on the device and confirm wave alerts fire.
