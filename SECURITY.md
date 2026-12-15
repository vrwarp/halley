# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue, pull request or discussion.

Use GitHub's private vulnerability reporting on this repository: open the **Security** tab and
choose **Report a vulnerability**
(<https://github.com/vrwarp/halley/security/advisories/new>).

Include what you found, how to reproduce it, which version you ran (`version` in
`/api/health`, or the Docker image tag) and what someone could do with it. Please leave out
real names, church details and data from a real install.

## What to expect

- An acknowledgement, usually within a week. Halley is maintained by one person, so there is no
  guaranteed response time.
- A private discussion of the report in the advisory, and a fix in a new release when the problem
  is confirmed.
- Credit in the advisory and the release notes, if you want it.
- The release that fixes it says so in its notes. To be told about new releases, watch the
  repository: **Watch → Custom → Releases**.

## Supported versions

Only the latest release (the newest `vX.Y.Z` tag, Docker Hub tag `latest`) gets security fixes.
`edge` and sha-tagged images built from `main` are not releases; update to the latest release
first.
