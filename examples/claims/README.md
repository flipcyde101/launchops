# Synthetic claims example

`manifest.json` is inert synthetic data. No real figures, files, URLs or accounts are involved, and the
named artifacts (`README.md`, `demo.mp4`, `social-card.png`, `demo.gif`) are identities only. The command
never opens them.

```bash
node ./bin/launchops.js claims --manifest examples/claims/manifest.json
node ./bin/launchops.js claims --manifest examples/claims/manifest.json --json
```

Expected result: status `fail`, exit code 1, exactly one finding.

- `social-card.png` at `overlay "headline"` shows `94% detection` for claim `C-DETECT` (simulated) with no
  simulated, seeded or fixture estimate label on that overlay. The README line and the video caption for the
  same number carry the label, but a label elsewhere does not count.
- The measured claim `C-CASES` (`1,284`) needs no label and stays acceptable in the README and in `demo.gif`.

Fix it by changing the overlay excerpt to something like `Simulated detection 94%`, then rerun for `pass` and exit 0.
