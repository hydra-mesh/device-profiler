# Release and rollback

Distribution uses GitHub Releases. Ordinary pushes verify a candidate and deploy
the demo after the browser matrix passes. They do not publish to npm or create tags.

1. Choose a new semantic version. Update package.json and its lockfile with
   `npm version X.Y.Z --no-git-tag-version` if needed. Add a matching
   `## X.Y.Z` section to CHANGELOG.md. Review declarations and document migration.
2. Run the [contributor checks](../CONTRIBUTING.md). Confirm the Stress workflow
   on the candidate and inspect Android logs, desktop reports and any skipped tests.
   Test the distribution artifact in an isolated application.
3. On the verified tree use a final commit with the exact subject `Release vX.Y.Z`.
   Push main without forcing. Do not pre-create a tag. The Test workflow validates
   the subject, changelog, package version, checksum, current main and unused tag.
   It publishes the tested Linux tarball and SHA256SUMS at the verified SHA.
4. In an empty directory verify the actual release, replacing the version as needed.

```sh
version=1.0.0
gh release download "v$version" --repo hydra-mesh/device-profiler
sha256sum --check SHA256SUMS
npm install --ignore-scripts "./hydra-mesh-device-profiler-$version.tgz"
```

Before the first release, download the **distribution** artifact of a successful
Test run and use the same checksum and install commands. Pin the verified file
or exact Git revision in the consumer lockfile. Retain the previous verified
archive. To roll back, reinstall that archive, restore the application lockfile
and retest the consumer. Revert the faulty source change on main and publish a
new patch after validation. Never move an existing tag. Document affected
schema and benchmark versions with any corrective release.
