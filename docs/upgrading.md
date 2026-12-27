# Upgrading Halley

Notes for the person who runs a Halley install, for updates that need more than
[`scripts/update.sh`](../scripts/update.sh). Read the section for the release you are moving to
before you update.

## Unused drafts are kept 90 days instead of 420

The default for `ARCHIVE_RETENTION_DAYS` is now 90. If your `.env` sets it, your number still applies.
If it does not, the first cleanup after the update starts deleting the files of published edits and
unfinished drafts that nobody used for more than 90 days. **The unpublished changes in those drafts
cannot be brought back.** To keep them longer, set the number before you update, for example
`ARCHIVE_RETENTION_DAYS=420`.

## Halley Help replaces reports

Halley Help replaces **Report a problem**, **My reports**, and the **Improvements** area, and is always on.
The update turns every existing report into a help case (database migration 18), with its own
reference code, under the reporter's **My help**; report conversations come along. Pictures that
were attached to reports are not kept: the folder `<DATA_DIR>/improvements/` can be deleted after
the update. The activity log of reports is not kept.

`HALLEY_IMPROVEMENTS` is no longer read. Halley starts with any value (it logs a warning while the
line is there); remove it from `.env` when convenient. No other changes are needed.

## Removing the AI developer and improved version

That earlier release removed the AI developer and the "improved version" of Halley (what
`HALLEY_IMPROVEMENTS=full` switched on), together with moving drafts between the two versions.
At that point, reports stayed: people could still report a problem or suggest an improvement, and
editors and admins could still read the reports and the activity log with
`HALLEY_IMPROVEMENTS=reports`. (Halley Help has since replaced reports; see above.)

You only have work to do if your install used `HALLEY_IMPROVEMENTS=full` or started the two extra
containers with `COMPOSE_PROFILES=improvements`. An install that used `off` or `reports` updates
as usual, and nothing below applies to it.

### What goes away

| Kind | Names |
|---|---|
| Containers | `canary-workspaces`, `developer` (Docker Compose names them `<project>-canary-workspaces-1` and `<project>-developer-1`, for example `halley-developer-1`) |
| Volumes | `halley-builds`, `halley-canary-workspaces`, `halley-developer` (with the project name in front, for example `halley_halley-builds`) |
| Image | `vrwarp/halley-developer` (an install built from source has a local `<project>-developer` image instead) |
| `.env` keys | see "Clean up `.env`" below |

Nothing in those volumes is needed anymore. Drafts that were on the improved version are not in
them either: a draft's work lives in the normal workspaces storage (the `workspaces/` folder next to
`docker-compose.prod.yml`, or the `halley-workspaces` volume in older setups) and in the control
plane's copy of its branch, and the database keeps its row.

The new control plane removes the developer's tables and settings from its database the first
time it starts (reports, their conversations and pictures, and the activity log stay). That cannot
be undone by going back to an older release: see "Going back" below.

### Order

Do it in this order. Each step says how to do it with the Docker Compose command line and with
Synology Container Manager (DSM).

1. **Back up and update.** Run `scripts/update.sh` as for any update. It backs up the database
   first, pulls (or builds) the new images, and restarts `control-plane` and `workspaces`. It warns
   when `COMPOSE_PROFILES` still names `improvements` and when the old containers still exist; that
   is expected at this point.

   On a NAS without a shell, back up first by copying the `data` folder (for example
   `/volume1/docker/halley/data`) while the project is stopped, then in **Container Manager →
   Project** select the project, **Action → Build** (or **Stop**, then **Clean**, then **Build**)
   so the new images are pulled and the containers recreated.

2. **Change `HALLEY_IMPROVEMENTS`.** The release that removed the developer refused to start with
   `HALLEY_IMPROVEMENTS=full` and logged: *HALLEY_IMPROVEMENTS=full is no longer supported: the AI
   developer and the improved version were removed. Set HALLEY_IMPROVEMENTS=reports to keep reports
   (or off), and see docs/upgrading.md.* From the Halley Help release on, the setting is not read at
   all (see "Halley Help replaces reports"); remove the line, then start the project again
   (`docker compose -f docker-compose.prod.yml up -d`, or **Action → Start** in Container Manager).

3. **Stop and remove the old containers.** The new Compose file no longer lists them, so Compose
   leaves them running:

   ```bash
   docker compose -f docker-compose.prod.yml up -d --remove-orphans
   ```

   or, by name:

   ```bash
   docker stop halley-canary-workspaces-1 halley-developer-1
   docker rm halley-canary-workspaces-1 halley-developer-1
   ```

   In Container Manager: **Container**, select each of the two containers, **Action → Stop**, then
   **Action → Delete**.

4. **Remove the volumes.** Look up their exact names first, then remove them:

   ```bash
   docker volume ls | grep -E 'halley-(builds|canary-workspaces|developer)'
   docker volume rm halley_halley-builds halley_halley-canary-workspaces halley_halley-developer
   ```

   If they were folders next to the Compose file (the production Compose file keeps its data in
   folders), delete those folders instead, for example in File Station
   (`/volume1/docker/halley/builds`, `canary-workspaces`, and `developer`), if you created
   them.

5. **Remove the image.**

   ```bash
   docker image rm vrwarp/halley-developer
   docker image prune
   ```

   `docker image prune` removes images no container uses anymore (it asks before removing
   anything). In Container Manager: **Image**, select `vrwarp/halley-developer`, **Delete**.

6. **Clean up `.env`** (below), and remove the `/next/` reverse-proxy rule if you made one (below).

### Clean up `.env`

Remove `improvements` from `COMPOSE_PROFILES`; delete the line if it was the only profile. Then
delete these keys if they are there. They do nothing anymore:

- `HALLEY_CODE_REPO`, `HALLEY_CODE_BASE_BRANCH`, `HALLEY_CODE_UPSTREAM_REPO`,
  `HALLEY_DEV_LOCAL_CODE_REPO`
- `HALLEY_DEPLOYED_COMMIT`
- `HALLEY_CANARY_WORKSPACE_HOST_URL`, `HALLEY_DEVELOPER_URL`, `HALLEY_BUILDS_DIR`
- `HALLEY_DEVELOPER_MODEL`, `HALLEY_DEVELOPER_TRIAGE_MODEL`, `HALLEY_DEVELOPER_REVIEW_MODEL`
- `HALLEY_DEVELOPER_DAILY_CAP_USD`, `HALLEY_DEVELOPER_RUN_E2E`, `HALLEY_DEVELOPER_TOKEN`
- `DEVELOPER_MEMORY_LIMIT`, `DEVELOPER_CPUSET`
- `CANARY_WORKSPACES_MEMORY_LIMIT`, `CANARY_MAX_ACTIVE_WORKSPACES`, `CANARY_WARM_POOL_SIZE`
- `HALLEY_E2E_WATCHDOG_MS` (it was only there for the developer's browser tests)

Keep `HALLEY_BUILD_SHA` (an install built from source still uses it) and everything else. Once you
are on the Halley Help release, you can delete `HALLEY_IMPROVEMENTS` as well (see "Halley Help
replaces reports" above).

### Credentials the developer used

The developer had no key of its own: it reached GitHub and the models through the control plane,
with the credentials in `.env`. If you gave Halley's GitHub credential (`GITHUB_TOKEN`, or the
GitHub App installation) access to a fork of Halley's code only for the developer, remove that
access now: delete the token if it was a separate one, or take the fork out of the GitHub App
installation's repositories. If you made an API key only for the developer's models (for example a
second Anthropic or OpenCode Go key), revoke it at the provider. `HALLEY_DEVELOPER_TOKEN` was
derived from `SESSION_SECRET` and needs nothing beyond deleting the line.

### The `/next/` reverse-proxy rule

The improved version's screens were served at `<your Halley address>/next/`. Halley no longer
answers there (the address shows the ordinary app). If you added a reverse-proxy rule for
`/next/`, delete it. On Synology: **DSM → Control Panel → Login Portal → Advanced → Reverse
Proxy**, select the rule, **Delete**. The rule for Halley itself stays.

### How to check

```bash
docker ps --format '{{.Names}}'
```

lists exactly two Halley containers, `…-control-plane-1` and `…-workspaces-1`. In Container
Manager, **Container** shows the same two running. Then open
`<your Halley address>/api/health/doctor`: it should report no
errors. (After the Halley Help release, reports are help cases under
**My help**; see "Halley Help replaces reports" above.)

### If you skip the cleanup

The update itself works without steps 3 to 6, but the old `canary-workspaces` and `developer`
containers keep running with nothing to talk to, and keep their memory (up to 8 GB between them)
and their volumes' disk space. They do no harm to the rest of Halley; stop and remove them as in
step 3 when you can. `scripts/update.sh` reminds you at every update while they exist.

### Going back

`scripts/update.sh --rollback` returns to the images that ran before, and the database backup it
made can be restored (the script prints how). Without restoring that backup, going back to the
earlier release does not bring back what this release removed: the developer's changes, its queue
and spending, invitations, what was on the improved version, and the earlier conversations kept for
drafts that moved between versions are gone from the database, and removed volumes are gone for
good.
