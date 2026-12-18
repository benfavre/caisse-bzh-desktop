// Direct distribution only. Partner Center signs Store packages separately.
const base = require("./electron-builder.base.cjs");
const profile = process.env.WINDOWS_SIGNING_PROFILE?.trim();
const publisher = process.env.WINDOWS_SIGNING_PUBLISHER?.trim();
module.exports = base;

if (profile || publisher) {
  if (!profile || !publisher || !/^CN=.+/i.test(publisher) || /[\r\n]/.test(publisher)) {
    throw new Error("Provide WINDOWS_SIGNING_PROFILE and the full WINDOWS_SIGNING_PUBLISHER certificate subject.");
  }
  if (process.env.WIN_CSC_LINK) throw new Error("Choose either Azure Artifact Signing or WIN_CSC_LINK.");
  if (process.env.GITHUB_ACTIONS === "true") {
    for (const name of ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"]) {
      if (!process.env[name]?.trim()) throw new Error("Missing Windows signing credential: " + name);
    }
  }
  module.exports = {
    ...base,
    afterPack: require("./scripts/windows-worker-manifest.cjs"),
    win: {
      ...base.win,
      forceCodeSigning: true,
      verifyUpdateCodeSignature: true,
      azureSignOptions: {
        endpoint: "https://neu.codesigning.azure.net",
        codeSigningAccountName: "webdesign29-signing",
        certificateProfileName: profile,
        publisherName: publisher,
        fileDigest: "SHA256",
        timestampRfc3161: "http://timestamp.acs.microsoft.com",
        timestampDigest: "SHA256",
      },
    },
  };
}
