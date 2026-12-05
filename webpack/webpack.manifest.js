/* eslint-disable @typescript-eslint/no-var-requires */
const base = require("../manifest/manifest.json");
const chromium = require("../manifest/chrome-manifest-extra.json");
const firefox = require("../manifest/firefox-manifest-extra.json");
const safari = require("../manifest/safari-manifest-extra.json");

class BuildManifest {
    constructor({ browser }) {
        this.browser = browser;
    }

    apply(compiler) {
        compiler.hooks.thisCompilation.tap("BuildManifest", compilation => {
            const { Compilation, sources } = compiler.webpack;
            compilation.hooks.processAssets.tap({
                name: "BuildManifest",
                stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
            }, () => {
                const platform = this.browser === "firefox" ? firefox : this.browser === "safari" ? safari : chromium;
                const manifest = { ...base, ...platform };
                // Firefox and Safari MV2 load the main-world bridge via the isolated entry.
                const matches = ["https://www.bilibili.com/*", "https://player.bilibili.com/*"];
                const shared = { matches, all_frames: true, run_at: "document_start" };
                manifest.content_scripts = [{ ...shared, js: ["js/content.js"], css: ["danmaku/decorations.css"] }];
                if (manifest.manifest_version === 3) {
                    manifest.content_scripts.push({ ...shared, js: ["js/document.js"], world: "MAIN" });
                }
                compilation.emitAsset("manifest.json", new sources.RawSource(JSON.stringify(manifest, null, 2) + "\n"));
            });
        });
    }
}

module.exports = BuildManifest;
