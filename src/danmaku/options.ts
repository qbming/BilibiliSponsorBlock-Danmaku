import { mountRuleSettings } from "./ruleSettings";

const dispose = mountRuleSettings(document.querySelector<HTMLElement>("#rule-settings"));
window.addEventListener("pagehide", event => {
    if (!event.persisted) dispose();
});
