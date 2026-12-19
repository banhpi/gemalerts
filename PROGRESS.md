# Progress — GEM Alerts v1.3.2 (fix release)

- [x] Group B timer anchor fixed to 2026-12-19T21:00:00-05:00 (2026-12-20T02:00:00Z); Groups A and C untouched
- [x] Group B migration/diagnostics re-based on the Group B anchor; tests updated and passing
- [x] Glowing ACTIVE badge for bosses: top banner (`GROUP B` / `GROUP B AND C` / `GROUP A, B, AND C`) + per-group headers; active windows A=5m / B=20m / C=30m; hidden-only groups excluded; reuses `.status-badge.is-active` faction styling
- [x] Version bumped to 1.3.2 (package.json, package-lock.json, fieldBosses.js, updateChecker.js, index.html, android/app/build.gradle)
- [x] v1.3.2 initial release broke UI (diagnostics button + render crash on localStorage date parse)
- [x] Removed Copy Group B Diagnostics button from index.html + dashboard.js
- [x] Fixed startup render crash: defensive zoneParts() null handling in loadDungeonRuns/wallTimeToEpoch/scheduleOccurrences; try/catch around render() panels and tick()
- [x] Windows .exe rebuilt (dist-v1.3.2/gem-alerts-setup.exe)
- [x] Android .apk rebuilt (dist-v1.3.2/gem-alerts-1.3.2.apk)
- [x] Changes committed (bf84183), tagged v1.3.2, pushed to GitHub (main --force)
- [x] v1.3.2 GitHub Release created: https://github.com/banhpi/gemalerts/releases/tag/v1.3.2
- [x] Assets uploaded: gem-alerts-setup.exe (129MB) + gem-alerts-1.3.2.apk (5.9MB)
- [x] Group B force-alignment on startup: `migrateGroupBTargets` no longer skips based on `GROUP_B_MIGRATION_KEY`; every Group B boss target off the `21:00:00-05:00` 10-hour grid is replaced with `nextCanonicalGroupBTarget(now, GROUP_B_ANCHOR_MS)` (9:00 PM ET, then 10h steps). Groups A and C untouched.
- [x] Commit b69821c, tag v1.3.2 (forced), pushed to main
- [x] GitHub Release v1.3.2 assets replaced: gem-alerts-setup.exe (129MB, new digest) + gem-alerts-1.3.2.apk (5.9MB, new digest)
- [x] Fixed package.json build.files: replaced renderer.js + weeklySchedule.js with dashboard.js + updateChecker.js so the packaged .exe includes all required app files (previous .exe was blank because electron-builder excluded dashboard.js/updateChecker.js)
- [x] Rebuilt Windows .exe with fixed files array and re-uploaded to v1.3.2 GitHub Release
