module.exports = {
    "roots": [
        "test"
    ],
    "setupFiles": [
        "<rootDir>/test/setupPolyfills.js"
    ],
    "transform": {
        "^.+\\.tsx?$": "ts-jest"
    },
    "moduleNameMapper": {
        "(^|/)public/danmaku/default-rules\\.json$": "<rootDir>/test/fixtures/danmaku-default-rules.json"
    },
    "reporters": ["default", "github-actions"]
};
