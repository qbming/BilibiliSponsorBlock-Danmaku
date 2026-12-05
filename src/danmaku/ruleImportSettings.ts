import { maxRuleFileSize, parseRuleImport, planRuleImport, RuleImportPlan } from "./ruleImport";
import { readRules, RulePack, saveImportedRules } from "./storage";
import { button, element } from "./ui";

export function mountRuleImport(doc: Document): HTMLElement {
    const node = element(doc, "div", "rule-import");
    const field = element(doc, "label", "field", "导入规则文件");
    const picker = element(doc, "input");
    picker.id = "rule-import-file";
    picker.type = "file";
    picker.accept = ".json,application/json";
    field.append(picker);
    const status = element(doc, "p", "status rule-editor-status");
    status.setAttribute("role", "status");
    const preview = element(doc, "ul", "rule-import-preview");
    preview.id = "rule-import-preview";
    preview.tabIndex = 0;
    const apply = button(doc, "确认导入", "primary");
    const cancel = button(doc, "取消导入", "ghost");
    const actions = element(doc, "div", "list-actions");
    actions.append(apply, cancel);
    node.append(field, status, preview, actions);

    let picked: RulePack | undefined;
    let snapshot = "";
    let sequence = 0;
    const stamp = ({ builtIn, rules, intervals }: RulePack) => JSON.stringify({ builtIn, rules, intervals });
    const setStatus = (message: string, error = false) => {
        status.textContent = message;
        status.classList.toggle("error", error);
    };
    const clearPreview = () => {
        preview.replaceChildren();
        preview.hidden = true;
        actions.hidden = true;
    };
    const showPreview = (plan: RuleImportPlan, prefix = "") => {
        preview.replaceChildren(...plan.details.map(detail => element(doc, "li", "", detail)));
        preview.hidden = !plan.details.length;
        actions.hidden = false;
        apply.disabled = !plan.details.length;
        setStatus(`${prefix}${plan.details.length} 项变更，${plan.unchanged} 项相同。`);
    };
    clearPreview();

    picker.onchange = async () => {
        const file = picker.files?.[0];
        const request = ++sequence;
        picked = undefined;
        clearPreview();
        setStatus("");
        if (!file) return;
        try {
            if (file.size > maxRuleFileSize) throw new Error("规则文件超过 1 MB。");
            const incoming = parseRuleImport(await file.text());
            const current = await readRules();
            if (request !== sequence) return;
            picked = incoming;
            snapshot = stamp(current);
            showPreview(planRuleImport(incoming, current));
        } catch (error) {
            if (request === sequence) setStatus(error instanceof Error ? error.message : "无法读取规则文件。", true);
        } finally {
            if (request === sequence) picker.value = "";
        }
    };
    cancel.onclick = () => {
        sequence++;
        picked = undefined;
        clearPreview();
        setStatus("");
    };
    apply.onclick = async () => {
        if (apply.disabled || !picked) return;
        apply.disabled = true;
        picker.disabled = true;
        cancel.disabled = true;
        try {
            const current = await readRules();
            const plan = planRuleImport(picked, current);
            const latest = stamp(current);
            if (latest !== snapshot) {
                snapshot = latest;
                showPreview(plan, "本地规则已变化，请核对新的预览。");
                return;
            }
            if (!plan.details.length) {
                showPreview(plan);
                return;
            }
            await saveImportedRules(plan.changes);
            picked = undefined;
            clearPreview();
            setStatus(`已导入 ${plan.details.length} 项变更。`);
        } catch {
            setStatus("导入失败，请重试。", true);
            apply.disabled = false;
        } finally {
            picker.disabled = false;
            cancel.disabled = false;
        }
    };
    return node;
}
