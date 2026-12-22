import { useId, useRef, useState, type FormEvent } from "react";
import {
  formatFormAnswers,
  normalizeFormColor,
  type FormOption,
  type FormQuestion,
  type QuestionForm,
} from "../../../questionForm";

type AnswerMap = Record<string, string | string[]>;

const inputClass =
  "h-8 w-full rounded-md border border-border bg-white px-2.5 text-sm text-fg outline-none transition-colors placeholder:text-meta focus:border-accent disabled:cursor-default disabled:bg-surface-warm disabled:text-muted";
const textareaClass =
  "w-full resize-y rounded-md border border-border bg-white px-2.5 py-2 text-sm leading-[1.55] text-fg outline-none transition-colors placeholder:text-meta focus:border-accent disabled:cursor-default disabled:bg-surface-warm disabled:text-muted";
const choiceRowClass =
  "flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm transition-colors";

function initialAnswer(question: FormQuestion): string | string[] {
  if (question.type === "checkbox") {
    const raw = Array.isArray(question.defaultValue)
      ? question.defaultValue
      : typeof question.defaultValue === "string" && question.defaultValue.trim().length > 0
        ? [question.defaultValue]
        : [];
    return question.maxSelections ? raw.slice(0, question.maxSelections) : [...raw];
  }
  if (question.type === "switch") {
    return question.defaultValue === "true" || question.defaultValue === "1" ? "true" : "false";
  }
  if (question.type === "color") {
    return typeof question.defaultValue === "string"
      ? (normalizeFormColor(question.defaultValue) ?? "#1a73e8")
      : "#1a73e8";
  }
  return typeof question.defaultValue === "string" ? question.defaultValue : "";
}

function buildInitialAnswers(form: QuestionForm, submitted?: AnswerMap): AnswerMap {
  const answers: AnswerMap = {};
  for (const question of form.questions) {
    if (submitted && question.id in submitted) {
      answers[question.id] = submitted[question.id]!;
    } else {
      answers[question.id] = initialAnswer(question);
    }
  }
  return answers;
}

function isAnswered(question: FormQuestion, value: string | string[] | undefined): boolean {
  if (question.type === "switch") return true;
  if (Array.isArray(value)) return value.some((item) => item.trim().length > 0);
  return typeof value === "string" && value.trim().length > 0;
}

/** 卡片里给人看的答案摘要：选项显示 label，不暴露 `[value: …]` 机器后缀 */
function friendlyAnswer(question: FormQuestion, value: string | string[] | undefined): string {
  const labelOf = (raw: string): string => {
    const match = question.options?.find(
      (option) => option.value === raw || option.label === raw,
    );
    return match?.label ?? raw;
  };
  if (question.type === "switch") {
    if (value === "false") return "否";
    if (value === "true") return "是";
    return value === undefined || value === "" ? "否" : String(value);
  }
  if (Array.isArray(value)) {
    const items = value.filter((item) => item.trim().length > 0);
    return items.length > 0 ? items.map(labelOf).join("、") : "未填写";
  }
  if (typeof value === "string" && value.trim().length > 0) return labelOf(value.trim());
  return "未填写";
}

function cleanColorAnswers(form: QuestionForm, answers: AnswerMap): AnswerMap {
  const out: AnswerMap = { ...answers };
  for (const question of form.questions) {
    if (question.type !== "color") continue;
    const value = out[question.id];
    if (typeof value === "string") {
      const normalized = normalizeFormColor(value);
      if (normalized) out[question.id] = normalized;
    }
  }
  return out;
}

interface QuestionFormCardProps {
  form: QuestionForm;
  /** 仍能提交：本轮已结束且之后还没有用户消息 */
  interactive: boolean;
  /** 回复仍在生成中（表单已解析但还没轮到这个表单交互） */
  busy: boolean;
  /** 后续用户消息里已经解析出的答案；存在时表单只读并显示摘要 */
  submittedAnswers?: AnswerMap;
  /** 提交后通过现有发送链路把答案作为下一条用户消息发出去 */
  onSubmit: (text: string) => Promise<boolean>;
}

export function QuestionFormCard({
  form,
  interactive,
  busy,
  submittedAnswers,
  onSubmit,
}: QuestionFormCardProps) {
  const [answers, setAnswers] = useState<AnswerMap>(() =>
    buildInitialAnswers(form, submittedAnswers),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const lockedSubmitted = submittedAnswers !== undefined;
  const locked = lockedSubmitted || !interactive;
  const editable = !locked && !submitting;

  const setAnswer = (id: string, value: string | string[]) => {
    setAnswers((prev) => ({ ...prev, [id]: value }));
    if (showErrors) setShowErrors(false);
    if (submitError) setSubmitError(null);
  };

  const send = async (payload: AnswerMap) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const ok = await onSubmit(formatFormAnswers(form, cleanColorAnswers(form, payload)));
      if (!ok) setSubmitError("发送失败，请重试。");
    } catch (err) {
      setSubmitError(`发送失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      sendingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editable) return;
    const missing = form.questions.filter(
      (question) => question.required && !isAnswered(question, answers[question.id]),
    );
    if (missing.length > 0) {
      setShowErrors(true);
      setSubmitError(null);
      return;
    }
    void send(answers);
  };

  const handleSkip = () => {
    if (!editable) return;
    setShowErrors(false);
    void send({});
  };

  return (
    <div
      className="mt-2 overflow-hidden rounded-lg border border-border bg-white"
      data-testid="question-form"
      data-form-id={form.id}
    >
      <div className="flex items-start justify-between gap-2 border-b border-border-soft px-3.5 py-2.5">
        <div className="min-w-0 text-sm font-semibold leading-[1.4] text-fg">{form.title}</div>
        {lockedSubmitted && (
          <span className="flex-none rounded-full bg-success-bg px-2 py-0.5 text-2xs font-medium text-success">
            已回答
          </span>
        )}
      </div>
      <div className="px-3.5 py-3">
        {lockedSubmitted ? (
          <div className="flex flex-col gap-1.5" data-testid="question-form-summary">
            {form.questions.map((question) => (
              <div key={question.id} className="flex gap-2 text-sm leading-[1.5]">
                <span className="w-[38%] flex-none break-words text-muted">{question.label}</span>
                <span className="min-w-0 flex-1 break-words text-fg">
                  {friendlyAnswer(question, submittedAnswers?.[question.id])}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3">
            {form.questions.map((question) => (
              <QuestionField
                key={question.id}
                question={question}
                value={answers[question.id]}
                onChange={(value) => setAnswer(question.id, value)}
                disabled={!editable}
                showError={showErrors && !!question.required && !isAnswered(question, answers[question.id])}
              />
            ))}
            {submitError && <div className="text-xs text-danger">{submitError}</div>}
            {locked ? (
              <div className="text-xs text-muted">
                {busy ? "回复生成中…" : "后续对话已开始，这份问题已失效。"}
              </div>
            ) : (
              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={!editable}
                  onClick={handleSkip}
                  className="rounded-md px-2.5 py-1.5 text-sm text-muted transition-colors hover:bg-surface-warm hover:text-fg disabled:cursor-default disabled:opacity-50"
                >
                  跳过
                </button>
                <button
                  type="submit"
                  disabled={!editable}
                  className="rounded-md bg-fg px-3.5 py-1.5 text-sm font-medium text-white transition-colors hover:bg-fg2 disabled:cursor-default disabled:opacity-50"
                >
                  {submitting ? "发送中…" : (form.submitLabel ?? "提交回答")}
                </button>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}

/** 未闭合的表单流式占位：不闪原始标记，提示正在生成问题 */
export function QuestionFormLoading() {
  return (
    <div
      className="mt-2 flex items-center gap-2 rounded-lg border border-dashed border-border bg-surface-warm px-3.5 py-2.5 text-sm text-muted"
      data-testid="question-form-loading"
    >
      <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-accent" />
      正在生成澄清问题…
    </div>
  );
}

function QuestionField({
  question,
  value,
  onChange,
  disabled,
  showError,
}: {
  question: FormQuestion;
  value: string | string[] | undefined;
  onChange: (value: string | string[]) => void;
  disabled: boolean;
  showError: boolean;
}) {
  const id = useId();
  const stringValue = typeof value === "string" ? value : "";
  const arrayValue = Array.isArray(value) ? value : [];
  const options = question.options ?? [];
  const optionValues = new Set(options.map((option) => option.value));
  const finiteChoice =
    question.type === "radio" || question.type === "checkbox" || question.type === "select";
  const allowCustom = finiteChoice && question.allowCustom !== false;

  return (
    <div className="flex flex-col gap-1.5" data-question-id={question.id}>
      <div className="flex items-baseline gap-1 text-sm font-medium text-fg" id={`${id}-label`}>
        <span className="break-words">{question.label}</span>
        {question.required && (
          <span className="flex-none text-danger" aria-label="必填">
            *
          </span>
        )}
      </div>
      {question.help && <div className="-mt-0.5 text-xs text-muted">{question.help}</div>}
      <QuestionControl
        id={id}
        question={question}
        options={options}
        optionValues={optionValues}
        stringValue={stringValue}
        arrayValue={arrayValue}
        allowCustom={allowCustom}
        disabled={disabled}
        onChange={onChange}
      />
      {showError && <div className="text-xs text-danger">此项为必填</div>}
    </div>
  );
}

function QuestionControl({
  id,
  question,
  options,
  optionValues,
  stringValue,
  arrayValue,
  allowCustom,
  disabled,
  onChange,
}: {
  id: string;
  question: FormQuestion;
  options: FormOption[];
  optionValues: Set<string>;
  stringValue: string;
  arrayValue: string[];
  allowCustom: boolean;
  disabled: boolean;
  onChange: (value: string | string[]) => void;
}) {
  const customPlaceholder = question.customPlaceholder ?? "其他…（填写你的答案）";

  if (question.type === "radio" || question.type === "checkbox") {
    const isMulti = question.type === "checkbox";
    const selected = isMulti ? arrayValue : [];
    const selectedOptions = selected.filter((item) => optionValues.has(item));
    const toggle = (optionValue: string, checked: boolean) => {
      if (!isMulti) {
        onChange(optionValue);
        return;
      }
      const next = checked
        ? [...selectedOptions, optionValue]
        : selectedOptions.filter((item) => item !== optionValue);
      if (
        checked &&
        question.maxSelections !== undefined &&
        next.length > question.maxSelections
      ) {
        return;
      }
      const customItems = selected.filter((item) => !optionValues.has(item));
      onChange([...next, ...customItems]);
    };
    const customValue = isMulti
      ? arrayValue.filter((item) => !optionValues.has(item)).join(", ")
      : optionValues.has(stringValue)
        ? ""
        : stringValue;
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-col gap-1.5" role={isMulti ? "group" : "radiogroup"} aria-labelledby={`${id}-label`}>
          {options.map((option) => {
            const checked = isMulti ? selected.includes(option.value) : stringValue === option.value;
            const limitReached =
              isMulti &&
              question.maxSelections !== undefined &&
              selectedOptions.length >= question.maxSelections &&
              !checked;
            return (
              <label
                key={option.value}
                className={`${choiceRowClass} ${
                  checked
                    ? "border-accent bg-accent-soft"
                    : "border-border-soft bg-white hover:bg-surface-warm"
                } ${disabled || limitReached ? "cursor-default opacity-60" : "cursor-pointer"}`}
              >
                <input
                  type={isMulti ? "checkbox" : "radio"}
                  name={`${id}-choice`}
                  value={option.value}
                  checked={checked}
                  disabled={disabled || limitReached}
                  onChange={(event) => toggle(option.value, event.target.checked)}
                  className="mt-[3px] size-3.5 flex-none"
                  style={{ accentColor: "var(--accent)" }}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="break-words text-fg">{option.label}</span>
                    {option.trailingLabel && (
                      <span className="ml-auto flex-none text-xs text-meta">{option.trailingLabel}</span>
                    )}
                  </span>
                  {option.description && (
                    <span className="mt-0.5 block text-xs leading-[1.45] text-muted">
                      {option.description}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
        {isMulti && question.maxSelections !== undefined && (
          <div className="text-xs text-meta">
            最多选择 {question.maxSelections} 项（已选 {selectedOptions.length} 项）
          </div>
        )}
        {allowCustom && (
          <div className="flex items-center gap-2">
            <span className="flex-none text-xs text-muted">{question.customLabel ?? "其他"}</span>
            <input
              type="text"
              value={customValue}
              disabled={disabled}
              placeholder={customPlaceholder}
              onChange={(event) => {
                const text = event.target.value;
                if (isMulti) {
                  const selectedOptions = arrayValue.filter((item) => optionValues.has(item));
                  const trimmed = text.trim();
                  onChange(trimmed ? [...selectedOptions, trimmed] : selectedOptions);
                } else {
                  onChange(text);
                }
              }}
              className={inputClass}
            />
          </div>
        )}
      </div>
    );
  }

  if (question.type === "select") {
    const known = optionValues.has(stringValue);
    const customValue = known ? "" : stringValue;
    const groups = new Map<string, FormOption[]>();
    for (const option of options) {
      const key = option.group ?? "";
      const list = groups.get(key) ?? [];
      list.push(option);
      groups.set(key, list);
    }
    const flat = groups.size <= 1 && groups.has("");
    const renderOption = (option: FormOption) => (
      <option key={option.value} value={option.value}>
        {option.label}
        {option.trailingLabel ? ` (${option.trailingLabel})` : ""}
      </option>
    );
    return (
      <div className="flex flex-col gap-1.5">
        <select
          value={stringValue}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={inputClass}
          aria-labelledby={`${id}-label`}
        >
          <option value="">{question.placeholder ?? "请选择"}</option>
          {flat
            ? (groups.get("") ?? []).map(renderOption)
            : [...groups.entries()].map(([group, items]) =>
                group ? (
                  <optgroup key={group} label={group}>
                    {items.map(renderOption)}
                  </optgroup>
                ) : (
                  <optgroup key="__ungrouped" label="其他">
                    {items.map(renderOption)}
                  </optgroup>
                ),
              )}
          {customValue.trim().length > 0 && !known && (
            <option value={customValue}>{customValue}</option>
          )}
        </select>
        {allowCustom && (
          <div className="flex items-center gap-2">
            <span className="flex-none text-xs text-muted">{question.customLabel ?? "其他"}</span>
            <input
              type="text"
              value={customValue}
              disabled={disabled}
              placeholder={customPlaceholder}
              onChange={(event) => onChange(event.target.value)}
              className={inputClass}
            />
          </div>
        )}
      </div>
    );
  }

  if (question.type === "textarea") {
    return (
      <textarea
        rows={3}
        value={stringValue}
        disabled={disabled}
        placeholder={question.placeholder}
        onChange={(event) => onChange(event.target.value)}
        className={textareaClass}
        aria-labelledby={`${id}-label`}
      />
    );
  }

  if (question.type === "switch") {
    const on = stringValue !== "false";
    return (
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          disabled={disabled}
          onClick={() => onChange(on ? "false" : "true")}
          className={`inline-flex h-6 w-11 flex-none items-center rounded-full border transition-colors disabled:cursor-default disabled:opacity-60 ${
            on ? "border-accent bg-accent" : "border-border-strong bg-surface-warm"
          }`}
        >
          <span
            aria-hidden="true"
            className={`size-4 rounded-full bg-white shadow-sm transition-transform duration-[160ms] ease-out ${
              on ? "translate-x-[22px]" : "translate-x-[3px]"
            }`}
          />
        </button>
        <span className="text-sm text-muted">{on ? "是" : "否"}</span>
      </div>
    );
  }

  if (question.type === "range") {
    const min = question.min ?? 0;
    const max = question.max ?? 100;
    const step = question.step ?? 1;
    const shown = stringValue.trim().length > 0 ? stringValue : String(min);
    return (
      <div className="flex items-center gap-2.5">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={shown}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1"
          style={{ accentColor: "var(--accent)" }}
          aria-labelledby={`${id}-label`}
        />
        <span className="w-10 flex-none text-right text-xs tabular-nums text-muted">{shown}</span>
      </div>
    );
  }

  if (question.type === "color") {
    const normalized = normalizeFormColor(stringValue) ?? "#1a73e8";
    return (
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={normalized}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 w-12 flex-none cursor-pointer rounded-md border border-border bg-white p-0.5 disabled:cursor-default disabled:opacity-60"
          aria-labelledby={`${id}-label`}
        />
        <input
          type="text"
          value={stringValue}
          disabled={disabled}
          placeholder="#1a73e8"
          onChange={(event) => onChange(event.target.value)}
          className={inputClass}
          aria-labelledby={`${id}-label`}
        />
      </div>
    );
  }

  // text / number / date / time / datetime-local / url / email / tel / file（降级为文本输入）
  const inputType = question.type === "file" ? "text" : question.type;
  const numeric = question.type === "number";
  return (
    <input
      type={inputType}
      value={stringValue}
      disabled={disabled}
      min={numeric ? question.min : undefined}
      max={numeric ? question.max : undefined}
      step={numeric ? question.step : undefined}
      placeholder={
        question.placeholder ??
        (question.type === "file" ? "填写文件路径，或在输入框下方添加附件" : undefined)
      }
      onChange={(event) => onChange(event.target.value)}
      className={inputClass}
      aria-labelledby={`${id}-label`}
    />
  );
}
