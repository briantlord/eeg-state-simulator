# Publishing the EEG State Simulator

The simulator and the website are separate repositories. Keep the application, its offline
download, and the validation files together under the same application version. Retain
previous downloads for experiment replay.

## Verify a release

1. Update the application version, lockfile, compatibility notes, and guide. A new
   application version need not change the signal generator version.
2. Install the pinned dependencies with `npm ci` and `python -m pip install -r requirements.txt`.
   Install Chromium with `npx playwright install --with-deps chromium` and fetch the
   [fsaverage inputs](../LICENSE-DATA.md) locally. Keep recordings and anatomy out of Git.
3. Run the following from the repository root in a clean release checkout. Use the
   same Python environment for verification and packaging. On a workstation with
   Chrome installed, set `EEGSIM_BROWSER_CHANNEL=chrome` to use that browser for both checks.

```sh
node tools/privacy/check.mjs --history
npm run verify
python tools/build/release.py
```

Each step must pass. Packaging checks the web worker and stylesheet against the
standalone app, checks the downloads against the independent readers, and ties the
gate reports to the current verification run. It rejects stale or mixed evidence.
The output directory is `prep/out/phase22/`.

| Download | Contents |
| --- | --- |
| HTML | The offline simulator and embedded worker |
| Desktop ZIP | The HTML, guide, import scripts, licences and checks |
| Web ZIP | The website entry point, scripts, style, licences and hashed manifest |
| Validation ZIP | Offline checks, independent reader checks, scientific controls and gate reports |
| SHA256SUMS.txt | SHA-256 digests for all four downloads |

## Publish a new version

Push the reviewed commit to `main`. After verification succeeds, create an annotated
tag on that exact commit. Substitute the new stable version in the following example.
Never move a published tag.

```sh
git tag -a v1.2.0 -m "EEG State Simulator 1.2.0"
git push origin refs/tags/v1.2.0
```

The [verification workflow](../.github/workflows/verify.yml) repeats the complete run
and checks that the tag matches the package version. Only a successful version-tag push
can reach the publishing job. The job checks the downloaded files again before creating
the [GitHub release](https://github.com/briantlord/eeg-state-simulator/releases).
If publication fails, check the workflow log and any existing draft before retrying.
Keep the previous website version live until all five files are available.

## Update the website

The website's **Update EEG State Simulator** workflow checks for a newer stable release
daily at 11:23 UTC. You can also run it from the site's Actions tab. It downloads
the public web ZIP, checks its digest and manifest, and opens a pull request to update
the managed simulator assets and the versioned links in the EEG section of Projects.
The website repository must allow Actions to create pull requests. No cross-repository
credential is needed. Review new scientific claims and any changes to the description
separately. The automation only changes version numbers in the description.

For a manual preview, run the following in the website checkout with a verified ZIP.

```sh
python -I tools/update_eeg.py --archive /path/to/EEG-Simulator-1.2.0-web.zip
git diff --stat
```

Check the preview at `/eeg-simulator/` over HTTPS or localhost. Load **Alpha fades into
theta**, jump to its blink in Compare, export an Experiment ZIP and open it again.
Confirm that the recording verifies, the worker loads from the simulator subdirectory
and the download links on Projects point to the same release. Merge the website pull
request and repeat the checks on the [public site](https://briantlord.com/eeg-simulator/).
If the deployment fails, revert the website update commit and redeploy. Retain the
published release, its tag, and the evidence so existing experiments remain readable.
