// Direct distribution only. Partner Center signs Store packages separately.
const base = require("./electron-builder.base.cjs");
const profile = process.env.WINDOWS_SIGNING_PROFILE?.trim();
const publisher = process.env.WINDOWS_SIGNING_PUBLISHER?.trim();
const certificate = process.env.WIN_CSC_LINK?.trim();
const required = process.env.REQUIRE_WINDOWS_SIGNING === "true";
const signed = !!(profile || certificate);

if (profile && certificate) throw new Error("Choose either Azure Artifact Signing or WIN_CSC_LINK.");
if (required || signed || publisher) {
  if (!signed || !/^CN=.+/i.test(publisher || "") || /[\r\n]/.test(publisher)) {
    throw new Error("Provide WINDOWS_SIGNING_PROFILE or WIN_CSC_LINK and the full WINDOWS_SIGNING_PUBLISHER certificate subject.");
  }
  if (profile && process.env.GITHUB_ACTIONS === "true") {
    for (const name of ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"]) {
      if (!process.env[name]?.trim()) throw new Error("Missing Windows signing credential: " + name);
    }
  }
}

module.exports = {
  ...base,
  async afterPack(context) {
    await require("./scripts/windows-runtime.cjs")(context);
    if (signed) await require("./scripts/windows-worker-manifest.cjs")(context);
  },
  win: {
    ...base.win,
    ...(signed && { forceCodeSigning: true, verifyUpdateCodeSignature: true }),
    ...(certificate && { signtoolOptions: { publisherName: publisher } }),
    ...(profile && {
      azureSignOptions: {
        endpoint: "https://neu.codesigning.azure.net",
        codeSigningAccountName: "webdesign29-signing",
        certificateProfileName: profile,
        publisherName: publisher,
        fileDigest: "SHA256",
        timestampRfc3161: "http://timestamp.acs.microsoft.com",
        timestampDigest: "SHA256",
      },
    }),
  },
};
