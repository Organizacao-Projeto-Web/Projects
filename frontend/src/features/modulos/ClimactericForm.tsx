import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AssessmentKind, ClinicalAssessmentInput, ClimactericStage, ClimactericSymptom, ClimactericV2Data } from "../../lib/types";
import { api } from "../../lib/api";
import "./PelvicAssessment.css";

const symptoms: { value: ClimactericSymptom; label: string }[] = [
  { value: "fogachos", label: "Ondas de calor" },
  { value: "sudorese_noturna", label: "Suores noturnos" },
  { value: "ressecamento_vaginal", label: "Ressecamento vaginal" },
  { value: "sintomas_urinarios", label: "Sintomas urinários" },
  { value: "dor_musculoesqueletica", label: "Queixas musculoesqueléticas" },
  { value: "alteracao_sono", label: "Alterações do sono" },
  { value: "alteracao_humor", label: "Alterações do humor" },
  { value: "outro", label: "Outro sintoma" },
];
export const climactericSymptomNames = Object.fromEntries(symptoms.map(x => [x.value, x.label])) as Record<ClimactericSymptom, string>;
export const climactericStageNames: Record<ClimactericStage, string> = {
  pre: "Pré-menopausa", peri: "Perimenopausa", pos: "Pós-menopausa",
};

const steps = ["Informações iniciais", "Histórico informado", "Sintomas relatados", "Qualidade de vida e funcionalidade", "Observações e finalização"];
type FieldValues = Record<string, string | string[]>;

function readFields(form: HTMLFormElement): FieldValues {
  const result: FieldValues = { sintomas: [] };
  for (const el of Array.from(form.elements)) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || !el.name) continue;
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      const values = result[el.name] as string[] | undefined;
      if (el.checked) result[el.name] = [...(values ?? []), el.value];
    } else {
      result[el.name] = el.value;
    }
  }
  return result;
}
function fillFields(form: HTMLFormElement, fields: Record<string, unknown>) {
  for (const el of Array.from(form.elements)) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || !el.name) continue;
    const value = fields[el.name];
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      el.checked = Array.isArray(value) && value.includes(el.value);
    } else if (typeof value === "string") {
      el.value = value;
    }
  }
}

export function ClimactericForm({ onSave, saving, patientId, demo, initialDraftId = null }: {
  onSave: (input: ClinicalAssessmentInput, draftId?: number | null) => Promise<void>;
  saving: boolean;
  patientId: number;
  demo: boolean;
  initialDraftId?: number | null;
}) {
  const [step, setStep] = useState(0);
  const [error, setError] = useState("");
  const [draftError, setDraftError] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const draftId = useRef<number | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const restoring = useRef(true);
  const changeNumber = useRef(0);

  useEffect(() => {
    let active = true;
    restoring.current = true;
    setLoading(true);
    draftId.current = null;
    async function restore() {
      try {
        if (!demo) {
          const list = await api.clinicalDrafts(patientId, "climaterio");
          if (!active) return;
          const draft = initialDraftId === null ? list[0] : list.find(item => item.id === initialDraftId);
          if (initialDraftId !== null && !draft) throw new Error("Rascunho solicitado não encontrado ou sem permissão.");
          if (draft && formRef.current) {
            draftId.current = draft.id;
            const fields = draft.dados as Record<string, unknown>;
            fillFields(formRef.current, fields);
            setStep(Math.min(steps.length - 1, Math.max(0, Number(fields.__etapa ?? 0) || 0)));
            setSaved(true);
          }
        }
      } catch (cause) {
        if (active) setDraftError((cause as Error).message);
      } finally {
        if (active) { restoring.current = false; setLoading(false); }
      }
    }
    void restore();
    return () => { active = false; if (debounce.current) clearTimeout(debounce.current); };
  }, [patientId, demo, initialDraftId]);

  function persist(targetStep = step): Promise<void> {
    if (demo) return Promise.resolve();
    if (!formRef.current || restoring.current) return Promise.reject(new Error("Formulário ainda não carregado."));
    if (initialDraftId !== null && draftId.current !== initialDraftId) return Promise.reject(new Error("Rascunho solicitado não foi carregado."));
    const snapshot = readFields(formRef.current);
    snapshot.__etapa = String(targetStep);
    const version = changeNumber.current;
    setPending(true);
    setSaved(false);
    const operation = queue.current.catch(() => undefined).then(async () => {
      const payload = { modulo: "climaterio" as const,
        tipo: (snapshot.tipo || "avaliacao_inicial") as AssessmentKind,
        schema_versao: 2 as const, dados: snapshot };
      const result = draftId.current === null
        ? await api.createClinicalDraft(patientId, payload)
        : await api.updateClinicalDraft(patientId, draftId.current, payload);
      draftId.current = result.id;
      setDraftError("");
      if (version === changeNumber.current) { setDirty(false); setSaved(true); }
    });
    queue.current = operation;
    return operation.then(() => { if (queue.current === operation) setPending(false); }).catch((cause: unknown) => {
      if (queue.current === operation) setPending(false);
      setDraftError((cause as Error).message);
      throw cause;
    });
  }
  function changed() {
    if (restoring.current) return;
    changeNumber.current += 1;
    setDirty(true);
    setSaved(false);
    setDraftError("");
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { void persist().catch(() => undefined); }, 1000);
  }
  async function move(to: number) {
    if (debounce.current) clearTimeout(debounce.current);
    setError("");
    try { await persist(to); setStep(to); }
    catch { setError("Não foi possível salvar o rascunho. Tente novamente."); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step !== 4 || loading || pending || saving) return;
    if (debounce.current) clearTimeout(debounce.current);
    setError("");
    try {
      if (!demo) await persist();
      const formEl = formRef.current;
      if (!formEl) return;
      const all = readFields(formEl);
      const text = (key: string) => typeof all[key] === "string" ? (all[key] as string).trim() : "";
      const optional = (key: string) => text(key) || null;
      if (!text("queixa_principal")) { setStep(0); setError("Informe a queixa principal antes de finalizar."); return; }
      const invalid = Array.from(formEl.elements).find(el =>
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && !el.validity.valid);
      if (invalid instanceof HTMLElement) {
        const section = invalid.closest(".reab-wizard-step");
        if (section) setStep(Array.from(formEl.querySelectorAll(".reab-wizard-step")).indexOf(section));
        setError("Revise os campos obrigatórios e seus limites."); return;
      }
      const falls = text("quedas_ultimos_12_meses");
      const dados: ClimactericV2Data = {
        queixa_principal: optional("queixa_principal"),
        dor_atual: text("dor_atual") === "" ? null : Number(text("dor_atual")),
        percepcao_paciente: optional("percepcao_paciente") as ClimactericV2Data["percepcao_paciente"],
        observacoes: optional("observacoes"), plano: optional("plano"),
        estagio_informado: optional("estagio_informado") as ClimactericV2Data["estagio_informado"],
        ultima_menstruacao: optional("ultima_menstruacao"),
        terapia_hormonal_informada: optional("terapia_hormonal_informada") as ClimactericV2Data["terapia_hormonal_informada"],
        sintomas: (all.sintomas as ClimactericSymptom[]).length ? all.sintomas as ClimactericSymptom[] : null,
        observacoes_sintomas: optional("observacoes_sintomas"),
        sexualidade_relatada: optional("sexualidade_relatada"),
        qualidade_vida_relatada: optional("qualidade_vida_relatada"),
        saude_ossea_informada: optional("saude_ossea_informada"),
        quedas_ultimos_12_meses: falls === "" ? null : Number(falls),
        sono_relatado: optional("sono_relatado"),
        humor_relatado: optional("humor_relatado"),
        avaliacao_funcional: optional("avaliacao_funcional"),
      };
      await onSave({ modulo: "climaterio", tipo: text("tipo") as AssessmentKind, schema_versao: 2, dados }, draftId.current);
    } catch (cause) { setError((cause as Error).message); }
  }

  return <form ref={formRef} className="form-stack pelvic-form pelvic-wizard" noValidate onInput={changed} onChange={changed} onSubmit={e => void submit(e)}>
    <h3>Nova avaliação — Climatério e Menopausa</h3>
    <p className="muted">Dados relatados pela paciente. A fase informada não equivale a diagnóstico; escalas ainda aguardam validação clínica.</p>
    <div className="reab-wizard-heading"><strong>Etapa {step + 1} de 5 — {steps[step]}</strong><span>{Math.round((step + 1) / 5 * 100)}%</span></div>
    <div className="reab-wizard-progress" aria-label={`Etapa ${step + 1} de 5`}>
      {steps.map((name, i) => <span key={name} className={i <= step ? "active" : ""} />)}
    </div>
    <section className="reab-wizard-step" hidden={step !== 0}>
      <label>Tipo de registro<select name="tipo" required defaultValue="avaliacao_inicial"><option value="avaliacao_inicial">Avaliação inicial</option><option value="reavaliacao">Reavaliação</option><option value="evolucao">Evolução</option></select></label>
      <label>Queixa principal<textarea name="queixa_principal" required minLength={1} maxLength={2000} rows={2}/></label>
      <div className="form-grid">
        <label>Dor atual (0–10)<input name="dor_atual" type="number" min="0" max="10" step="1" /></label>
        <label>Percepção da paciente<select name="percepcao_paciente" defaultValue=""><option value="">Não informada</option><option value="melhorou">Melhorou</option><option value="igual">Igual</option><option value="piorou">Piorou</option></select></label>
      </div>
    </section>
    <section className="reab-wizard-step" hidden={step !== 1}>
      <fieldset className="pelvic-fieldset"><legend>Histórico informado</legend>
        <div className="form-grid">
          <label>Fase informada<select name="estagio_informado" defaultValue=""><option value="">Não informada</option><option value="pre">Pré-menopausa</option><option value="peri">Perimenopausa</option><option value="pos">Pós-menopausa</option></select></label>
          <label>Última menstruação (se informada)<input name="ultima_menstruacao" type="date" /></label>
          <label>Uso de terapia hormonal informado<select name="terapia_hormonal_informada" defaultValue=""><option value="">Não informado</option><option value="sim">Sim</option><option value="nao">Não</option><option value="nao_sabe">Não sabe informar</option></select></label>
        </div>
      </fieldset>
    </section>
    <section className="reab-wizard-step" hidden={step !== 2}>
      <fieldset className="pelvic-fieldset"><legend>Sintomas relatados</legend>
        <div className="pelvic-checkboxes">{symptoms.map(s => <label key={s.value}><input name="sintomas" type="checkbox" value={s.value}/>{s.label}</label>)}</div>
        <label>Observações sobre os sintomas<textarea name="observacoes_sintomas" maxLength={2000} rows={2}/></label>
        <label>Relato sobre sono<textarea name="sono_relatado" maxLength={2000} rows={2}/></label>
        <label>Relato sobre humor<textarea name="humor_relatado" maxLength={2000} rows={2}/></label>
      </fieldset>
    </section>
    <section className="reab-wizard-step" hidden={step !== 3}>
      <fieldset className="pelvic-fieldset"><legend>Qualidade de vida e funcionalidade</legend>
        <label>Impacto na sexualidade<textarea name="sexualidade_relatada" maxLength={2000} rows={2}/></label>
        <label>Impacto na qualidade de vida<textarea name="qualidade_vida_relatada" maxLength={2000} rows={2}/></label>
        <label>Saúde óssea — dados informados, sem interpretação de exames<textarea name="saude_ossea_informada" maxLength={2000} rows={2}/></label>
        <label>Quedas nos últimos 12 meses (relatadas)<input name="quedas_ultimos_12_meses" type="number" min="0" max="100" step="1" /></label>
        <label>Avaliação funcional registrada<textarea name="avaliacao_funcional" maxLength={2000} rows={2}/></label>
      </fieldset>
    </section>
    <section className="reab-wizard-step" hidden={step !== 4}>
      <label>Observações clínicas<textarea name="observacoes" maxLength={4000} rows={2}/></label>
      <label>Plano registrado<textarea name="plano" maxLength={4000} rows={2}/></label>
      <p className="muted">Revise os registros antes da finalização. Somente a avaliação finalizada aparece no histórico clínico.</p>
    </section>
    {loading && <p role="status" className="muted">Carregando rascunho...</p>}
    {!loading && !demo && <p role="status" className="reab-wizard-save">{pending ? "Salvando rascunho..." : draftError ? `Erro no rascunho: ${draftError}` : dirty ? "Alterações ainda não salvas" : saved ? "Rascunho salvo no banco" : "O rascunho será salvo ao preencher"}</p>}
    {demo && <p className="muted">Modo demonstração: não armazena rascunhos no banco.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="reab-wizard-actions">
      <button type="button" className="secondary" disabled={step === 0 || loading || pending || saving} onClick={() => void move(step - 1)}>Anterior</button>
      {step < 4 ? <button type="button" className="primary" disabled={loading || pending || saving} onClick={() => void move(step + 1)}>Salvar e próximo</button>
        : <button type="submit" className="primary" disabled={loading || pending || saving}>{saving ? "Finalizando..." : "Finalizar avaliação"}</button>}
    </div>
  </form>;
}
