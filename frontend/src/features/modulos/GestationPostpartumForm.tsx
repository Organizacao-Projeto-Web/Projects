import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AssessmentKind, ClinicalAssessmentInput, GestationPostpartumV2Data, PregnancyComplaint } from "../../lib/types";
import { api } from "../../lib/api";
import "./PelvicAssessment.css";

const complaints: { value: PregnancyComplaint; label: string }[] = [
  { value: "lombalgia", label: "Lombalgia" }, { value: "dor_pelvica", label: "Dor pélvica" },
  { value: "incontinencia", label: "Incontinência urinária" }, { value: "edema", label: "Edema" },
  { value: "outra", label: "Outra queixa" },
];
export const gestationComplaintLabels = Object.fromEntries(complaints.map(x => [x.value, x.label])) as Record<PregnancyComplaint, string>;

const steps = ["Informações iniciais", "Histórico obstétrico", "Sintomas e acompanhamento", "Observações clínicas", "Conduta e finalização"];
type FieldValues = Record<string, string | string[]>;

function readFields(form: HTMLFormElement): FieldValues {
  const result: FieldValues = { queixas: [] };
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

export function GestationPostpartumForm({ onSave, saving, patientId, demo, initialDraftId = null }: {
  onSave: (value: ClinicalAssessmentInput, draftId?: number | null) => Promise<void>;
  saving: boolean;
  patientId: number;
  demo: boolean;
  initialDraftId?: number | null;
}) {
  const [fase, setFase] = useState<"gestacao" | "posparto">("gestacao");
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
    async function restore() {
      try {
        if (!demo) {
          const list = await api.clinicalDrafts(patientId, "gestacao_posparto");
          if (!active) return;
          const draft = initialDraftId === null ? list[0] : list.find(item => item.id === initialDraftId);
          if (initialDraftId !== null && !draft) throw new Error("Rascunho solicitado não encontrado ou sem permissão.");
          if (draft && formRef.current) {
            draftId.current = draft.id;
            const fields = draft.dados as Record<string, unknown>;
            fillFields(formRef.current, fields);
            const restoredPhase = fields.fase === "posparto" ? "posparto" : "gestacao";
            setFase(restoredPhase);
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
    snapshot.fase = fase;
    snapshot.__etapa = String(targetStep);
    const version = changeNumber.current;
    setPending(true);
    setSaved(false);
    const operation = queue.current.catch(() => undefined).then(async () => {
      const payload = { modulo: "gestacao_posparto" as const,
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
  async function next() {
    if (debounce.current) clearTimeout(debounce.current);
    setError("");
    try { await persist(Math.min(4, step + 1)); setStep(s => Math.min(4, s + 1)); }
    catch { setError("Não foi possível salvar o rascunho. Tente novamente."); }
  }
  async function previous() {
    if (debounce.current) clearTimeout(debounce.current);
    setError("");
    try { await persist(Math.max(0, step - 1)); setStep(s => Math.max(0, s - 1)); }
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
      const txt = (key: string) => typeof all[key] === "string" ? (all[key] as string).trim() : "";
      const optional = (key: string) => txt(key) || null;
      const numberOrNull = (key: string) => txt(key) === "" ? null : Number(txt(key));
      if (!txt("queixa_principal")) { setStep(0); setError("Informe a queixa principal antes de finalizar."); return; }
      const invalid = Array.from(formEl.elements).find(el =>
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && !el.validity.valid);
      if (invalid instanceof HTMLElement) {
        const section = invalid.closest(".reab-wizard-step");
        if (section) setStep(Array.from(formEl.querySelectorAll(".reab-wizard-step")).indexOf(section));
        setError("Revise os campos obrigatórios e seus limites."); return;
      }
      const gestacao = fase === "gestacao" ? {
        data_avaliacao: optional("data_avaliacao"), dum: optional("dum"), dpp_informada: optional("dpp_informada"),
        gestacoes: numberOrNull("gestacoes"), partos: numberOrNull("partos"), abortos: numberOrNull("abortos"),
        queixas: (all.queixas as PregnancyComplaint[]).length ? all.queixas as PregnancyComplaint[] : null,
        intercorrencias_relatadas: optional("intercorrencias_relatadas"),
        restricoes_medicas_informadas: optional("restricoes_medicas_informadas"),
      } : null;
      const posparto = fase === "posparto" ? {
        data_parto: optional("data_parto"),
        via_parto: optional("via_parto") as "vaginal" | "cesarea" | "outra" | null,
        lacracoes_relatadas: optional("lacracoes_relatadas"), cicatriz_observacoes: optional("cicatriz_observacoes"),
        diastase_cm: numberOrNull("diastase_cm"),
        amamentacao: txt("amamentacao") === "" ? null : txt("amamentacao") === "sim",
        retorno_atividade_fisica: optional("retorno_atividade_fisica") as "nao" | "parcial" | "sim" | null,
        queixas_relatadas: optional("queixas_relatadas"), sinais_alerta_relatados: optional("sinais_alerta_relatados"),
      } : null;
      if (gestacao?.dum && gestacao.data_avaliacao && gestacao.data_avaliacao < gestacao.dum) {
        setStep(1); setError("A avaliação não pode ser anterior à DUM."); return;
      }
      if (gestacao?.gestacoes != null && gestacao.partos != null && gestacao.partos > gestacao.gestacoes) {
        setStep(1); setError("O número de partos não pode superar o de gestações."); return;
      }
      const details: GestationPostpartumV2Data = {
        fase, gestacao, posparto, queixa_principal: optional("queixa_principal"),
        dor_atual: numberOrNull("dor_atual"),
        percepcao_paciente: optional("percepcao_paciente") as GestationPostpartumV2Data["percepcao_paciente"],
        observacoes: optional("observacoes"), plano: optional("plano"),
      };
      await onSave({ modulo: "gestacao_posparto", tipo: txt("tipo") as AssessmentKind, schema_versao: 2, dados: details }, draftId.current);
    } catch (cause) { setError((cause as Error).message); }
  }

  return <form ref={formRef} className="form-stack pelvic-form pelvic-wizard" noValidate onInput={changed} onChange={changed} onSubmit={event => void submit(event)}>
    <h3>Nova avaliação — Gestação e Pós-parto</h3>
    <p className="muted">Preencha em etapas. Os dados são salvos no banco e podem ser recuperados posteriormente.</p>
    <div className="reab-wizard-heading"><strong>Etapa {step + 1} de 5 — {steps[step]}</strong><span>{Math.round((step + 1) / 5 * 100)}%</span></div>
    <div className="reab-wizard-progress" aria-label={`Etapa ${step + 1} de 5`}>
      {steps.map((name, i) => <span key={name} className={i <= step ? "active" : ""} />)}
    </div>
    <section className="reab-wizard-step" hidden={step !== 0}>
      <label>Tipo de registro<select name="tipo" defaultValue="avaliacao_inicial" required><option value="avaliacao_inicial">Avaliação inicial</option><option value="reavaliacao">Reavaliação</option><option value="evolucao">Evolução</option></select></label>
      <label>Fase de cuidado<select name="fase" value={fase} onChange={event => setFase(event.target.value as "gestacao" | "posparto")}><option value="gestacao">Gestação</option><option value="posparto">Pós-parto</option></select></label>
      <label>Queixa principal<textarea name="queixa_principal" required minLength={1} maxLength={2000} rows={2}/></label>
      <div className="form-grid"><label>Dor atual (0–10)<input name="dor_atual" type="number" min="0" max="10" step="1" /></label>
      <label>Percepção da paciente<select name="percepcao_paciente" defaultValue=""><option value="">Não informada</option><option value="melhorou">Melhorou</option><option value="igual">Igual</option><option value="piorou">Piorou</option></select></label></div>
    </section>
    <section className="reab-wizard-step" hidden={step !== 1}>
      <fieldset className="pelvic-fieldset"><legend>{fase === "gestacao" ? "Histórico obstétrico" : "Histórico do parto"}</legend>
        <div className="form-grid">
          {fase === "gestacao" ? <>
            <label>Data desta avaliação<input name="data_avaliacao" type="date" /></label>
            <label>Data da última menstruação (DUM)<input name="dum" type="date" /></label>
            <label>Data provável do parto informada<input name="dpp_informada" type="date" /></label>
            <label>Gestações<input name="gestacoes" type="number" min="0" max="30" step="1" /></label>
            <label>Partos<input name="partos" type="number" min="0" max="30" step="1" /></label>
            <label>Abortos<input name="abortos" type="number" min="0" max="30" step="1" /></label>
          </> : <>
            <label>Data do parto<input name="data_parto" type="date" /></label>
            <label>Via do parto<select name="via_parto" defaultValue=""><option value="">Não informada</option><option value="vaginal">Vaginal</option><option value="cesarea">Cesárea</option><option value="outra">Outra</option></select></label>
            <label>Lacerações / episiotomia<textarea name="lacracoes_relatadas" rows={2} maxLength={1000}/></label>
            <label>Cicatriz / cicatrização<textarea name="cicatriz_observacoes" rows={2} maxLength={2000}/></label>
          </>}
        </div>
      </fieldset>
    </section>
    <section className="reab-wizard-step" hidden={step !== 2}>
      {fase === "gestacao" ? <fieldset className="pelvic-fieldset"><legend>Queixas e acompanhamento da gestação</legend>
        <div className="pelvic-checkboxes">{complaints.map(item => <label key={item.value}><input type="checkbox" name="queixas" value={item.value}/>{item.label}</label>)}</div>
        <label>Intercorrências relatadas<textarea name="intercorrencias_relatadas" rows={2} maxLength={2000}/></label>
        <label>Restrições médicas informadas<textarea name="restricoes_medicas_informadas" rows={2} maxLength={2000}/></label>
        <p className="muted">Idade gestacional calculada como referência numérica quando DUM e data da avaliação são informadas; sem diagnóstico automático.</p>
      </fieldset> : <fieldset className="pelvic-fieldset"><legend>Condições e acompanhamento pós-parto</legend>
        <div className="form-grid">
          <label>Diástase abdominal medida (cm) <small>[validar método]</small><input name="diastase_cm" type="number" min="0" max="30" step="0.1" /></label>
          <label>Amamentação<select name="amamentacao" defaultValue=""><option value="">Não informada</option><option value="sim">Sim</option><option value="nao">Não</option></select></label>
          <label>Retorno à atividade física<select name="retorno_atividade_fisica" defaultValue=""><option value="">Não informado</option><option value="nao">Ainda não</option><option value="parcial">Parcial</option><option value="sim">Sim</option></select></label>
        </div>
        <label>Queixas relatadas<textarea name="queixas_relatadas" rows={2} maxLength={2000}/></label>
        <label>Sinais de alerta relatados <small>[validar checklist clínico]</small><textarea name="sinais_alerta_relatados" rows={2} maxLength={2000}/></label>
      </fieldset>}
    </section>
    <section className="reab-wizard-step" hidden={step !== 3}>
      <label>Observações clínicas<textarea name="observacoes" rows={3} maxLength={4000}/></label>
    </section>
    <section className="reab-wizard-step" hidden={step !== 4}>
      <label>Plano registrado<textarea name="plano" rows={3} maxLength={4000}/></label>
      <p className="muted">Antes de finalizar, revise os dados das etapas anteriores. A avaliação só entra no histórico após a confirmação.</p>
    </section>
    {loading && <p role="status" className="muted">Carregando rascunho...</p>}
    {!loading && !demo && <p role="status" className="reab-wizard-save">{pending ? "Salvando rascunho..." : draftError ? `Erro no rascunho: ${draftError}` : dirty ? "Alterações ainda não salvas" : saved ? "Rascunho salvo no banco" : "O rascunho será salvo ao preencher"}</p>}
    {demo && <p className="muted">Modo demonstração: não armazena rascunhos no banco.</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="reab-wizard-actions">
      <button type="button" className="secondary" disabled={step === 0 || loading || pending || saving} onClick={() => void previous()}>Anterior</button>
      {step < 4 ? <button type="button" className="primary" disabled={loading || pending || saving} onClick={() => void next()}>Salvar e próximo</button>
        : <button type="submit" className="primary" disabled={loading || pending || saving}>{saving ? "Finalizando..." : "Finalizar avaliação"}</button>}
    </div>
  </form>;
}
