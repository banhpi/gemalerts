# Progress — GEM Alerts v1.3.2

- [x] Group B timer anchor fixed to 2026-12-19T21:00:00-05:00 (2026-12-20T02:00:00Z); Groups A and C untouched
- [x] Group B migration/diagnostics re-based on the Group B anchor; tests updated and passing
- [x] Glowing ACTIVE badge for bosses: top banner (`GROUP B` / `GROUP B AND C` / `GROUP A, B, AND C`) + per-group headers; active windows A=5m / B=20m / C=30m; hidden-only groups excluded; reuses `.status-badge.is-active` faction styling
- [x] Version bumped to 1.3.2 (package.json, package-lock.json, fieldBosses.js, updateChecker.js, index.html, android/app/build.gradle)
- [x] Windows .exe built (dist-v1.3.2/gem-alerts-setup.exe)
- [x] Android .apk built (dist-v1.3.2/gem-alerts-1.3.2.apk)
- [x] Changes committed, tagged v1.3.2, pushed to GitHub
- [ ] v1.3.2 GitHub Release created with gem-alerts-setup.exe + gem-alerts-1.3.2.apk assets (blocked: no gh CLI / GH_TOKEN)
