import "./PelvicAssessment.css";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../../lib/api";
import type { AssessmentKind, ClinicalAssessmentInput, PelvicAssessmentV2Data, PelvicSymptom } from "../../lib/types";

const symptoms: { id: PelvicSymptom; label: string }[] = [
  { id: "incontinencia_esforco", label: "Perda ao esforço" },
  { id: "incontinencia_urgencia", label: "Perda associada à urgência" },
  { id: "urgencia", label: "Urgência urinária" },
  { id: "nocturia", label: "Noctúria" },
  { id: "dor_pelvica", label: "Dor pélvica" },
  { id: "dispareunia", label: "Dor durante relação sexual" },
  { id: "constipacao", label: "Constipação" },
  { id: "prolapso", label: "Queixa de prolapso" },
];
export const symptomNames = Object.fromEntries(symptoms.map(({id,label}) => [id,label])) as Record<PelvicSymptom,string>;


const stepNames = ["Informações iniciais", "Histórico e sintomas", "Avaliação funcional", "Diário miccional", "Conduta e finalização"];
const CHECKBOX_FIELDS = new Set(["sintomas"]);

function readFields(form: HTMLFormElement): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const element of Array.from(form.elements)) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) || !element.name) continue;
    if (element instanceof HTMLInputElement && element.type === "checkbox") {
      const values = (result[element.name] as string[] | undefined) || [];
      if (element.checked) values.push(element.value);
      result[element.name] = values;
    } else {
      result[element.name] = element.value;
    }
  }
  return result;
}
function fillFields(form: HTMLFormElement, data: Record<string, unknown>) {
  for (const element of Array.from(form.elements)) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) || !element.name) continue;
    const raw = data[element.name];
    if (element instanceof HTMLInputElement && element.type === "checkbox") {
      element.checked = Array.isArray(raw) && raw.includes(element.value);
    } else if (typeof raw === "string") {
      element.value = raw;
    }
  }
}
export function PelvicAssessmentForm({ onSave, saving, patientId, demo, initialDraftId = null }: {
  onSave: (data: ClinicalAssessmentInput, draftId?: number | null) => Promise<void>;
  saving: boolean;
  patientId: number;
  demo: boolean;
  initialDraftId?: number | null;
}) {
  const [step, setStep] = useState(0);
  const [error, setError] = useState("");
  const [draftError, setDraftError] = useState("");
  const [pending, setPending] = useState(false);
  const [hydration, setHydration] = useState(true);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const draftId = useRef<number | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef<Record<string, string | string[]> | null>(null);
  const loading = useRef(true);

  useEffect(() => {
    let active = true;
    loading.current = true;
    async function restore() {
      try {
        if (!demo) {
          const list = await api.clinicalDrafts(patientId, "pelvica");
          if (!active) return;
          const draft = initialDraftId === null
            ? list[0]
            : list.find(item => item.id === initialDraftId);
          if (initialDraftId !== null && !draft) {
            throw new Error("Rascunho solicitado não encontrado ou sem permissão de acesso.");
          }
          if (draft && formRef.current) {
            draftId.current = draft.id;
            const fields = (draft.dados || {}) as Record<string, unknown>;
            fillFields(formRef.current, fields);
            setStep(Math.min(4, Math.max(0, Number(fields.__etapa ?? 0) || 0)));
            setSaved(true);
          }
        }
      } catch (cause) {
        if (active) setDraftError((cause as Error).message);
      } finally {
        if (active) { loading.current = false; setHydration(false); }
      }
    }
    void restore();
    return () => { active = false; if (timeout.current) clearTimeout(timeout.current); };
  }, [patientId, demo, initialDraftId]);

  function persist(targetStep = step): Promise<void> {
    if (demo || !formRef.current || loading.current) return Promise.resolve();
    if (initialDraftId !== null && draftId.current !== initialDraftId) return Promise.reject(new Error("Rascunho solicitado não foi carregado."));
    const snapshot = readFields(formRef.current);
    // A etapa é uma preferência de navegação, não uma informação clínica.
    snapshot.__etapa = String(targetStep);
    latest.current = snapshot;
    setPending(true);
    setSaved(false);
    const operation = queue.current.catch(() => undefined).then(async () => {
      const fields = latest.current;
      if (!fields) return;
      const body = { modulo: "pelvica" as const, tipo: (fields.tipo || "avaliacao_inicial") as AssessmentKind,
        schema_versao: 2 as const, dados: fields };
      const result = draftId.current == null
        ? await api.createClinicalDraft(patientId, body)
        : await api.updateClinicalDraft(patientId, draftId.current, body);
      draftId.current = result.id;
      setDraftError("");
      setSaved(true);
      setDirty(false);
    });
    queue.current = operation;
    return operation.then(() => { setPending(false); }).catch((cause: unknown) => {
      setPending(false);
      setDraftError((cause as Error).message);
      throw cause;
    });
  }

  function changed() {
    if (loading.current) return;
    setDirty(true);
    setSaved(false);
    setDraftError("");
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = setTimeout(() => { void persist().catch(() => undefined); }, 1000);
  }

  async function advance() {
    if (timeout.current) clearTimeout(timeout.current);
    setError("");
    // Salva a etapa preenchida antes de navegar.
    if (!demo) {
      try { await persist(Math.min(4, step + 1)); } catch { setError("Não foi possível salvar. Verifique a conexão e tente novamente."); return; }
    }
    setStep(previous => Math.min(4, previous + 1));
  }
  async function finish(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (timeout.current) clearTimeout(timeout.current);
    // A etapa atual pode conter alterações ainda não enviadas.
    if (!demo && dirty) {
      try { await persist(); } catch { e.preventDefault(); setError("Falha ao salvar o rascunho. Tente novamente."); return; }
    }
    const form = formRef.current;
    if (form && !form.checkValidity()) {
      const firstInvalid = Array.from(form.elements).find(element =>
        (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) && !element.validity.valid
      );
      const section = firstInvalid instanceof HTMLElement ? firstInvalid.closest(".reab-wizard-step") : null;
      if (section) {
        const sections = Array.from(form.querySelectorAll(".reab-wizard-step"));
        setStep(Math.max(0, sections.indexOf(section as HTMLElement)));
      }
      setError("Revise os campos obrigatórios e os limites informados.");
      return;
    }
    await submit(e);
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (step !== 4) return;
    if (pending || hydration) { setError("Aguarde a confirmação do salvamento do rascunho."); return; }
    if (draftError) { setError("Não foi possível salvar o rascunho. Tente novamente antes de finalizar."); return; }
    const form = new FormData(e.currentTarget);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    const optional = (key: string) => text(key) || null;
    const numeric = (key: string) => text(key) === "" ? null : Number(text(key));
    const selectedSymptoms = form.getAll("sintomas") as PelvicSymptom[];
    if (!text("queixa_principal")) { setStep(0); setError("Informe a queixa principal para finalizar."); return; }
    const icfq = numeric("iciq_frequencia");
    const icam = numeric("iciq_quantidade");
    const icim = numeric("iciq_interferencia");
    const iciqSome = [icfq, icam, icim].some(v => v !== null);
    const iciqFull = [icfq, icam, icim].every(v => v !== null);
    setError("");
    if (iciqSome && !iciqFull) {
      setError("Informe os três itens numéricos do ICIQ-SF ou deixe todos em branco.");
      return;
    }
    const diary = {
      data_inicio: optional("diario_inicio"),
      data_fim: optional("diario_fim"),
      ingestao_media_ml: numeric("ingestao_media_ml"),
      miccoes_por_dia: numeric("miccoes_por_dia"),
      nocturia_por_noite: numeric("nocturia_por_noite"),
      perdas_por_dia: numeric("perdas_por_dia"),
      episodios_urgencia_por_dia: numeric("episodios_urgencia_por_dia"),
      situacoes_perdas: optional("situacoes_perdas"),
      observacoes: optional("diario_observacoes"),
    };
    if (diary.data_inicio && diary.data_fim && diary.data_fim < diary.data_inicio) {
      setError("A data final do diário não pode ser anterior à inicial.");
      return;
    }
    const hasDiary = Object.values(diary).some(v => v !== null);
    const details: PelvicAssessmentV2Data = {
      queixa_principal: optional("queixa_principal"),
      dor_atual: numeric("dor_atual"),
      percepcao_paciente: text("percepcao_paciente") as PelvicAssessmentV2Data["percepcao_paciente"] || null,
      observacoes: optional("observacoes"),
      plano: optional("plano"),
      sintomas: selectedSymptoms.length ? selectedSymptoms : null,
      gestacoes: numeric("gestacoes"),
      partos: numeric("partos"),
      cirurgias_pelvicas: optional("cirurgias_pelvicas"),
      medicamentos_relevantes: optional("medicamentos_relevantes"),
      forca_oxford: numeric("forca_oxford"),
      avaliacao_assoalho_pelvico: optional("avaliacao_assoalho_pelvico"),
      iciq_sf: iciqFull ? {
        frequencia: icfq as number, quantidade: icam as 0 | 2 | 4 | 6,
        interferencia: icim as number,
      } : null,
      diario_miccional: hasDiary ? diary : null,
    };
    if (details.gestacoes !== null && details.partos !== null && details.partos > details.gestacoes) {
      setError("O número de partos não pode superar o de gestações.");
      return;
    }
    try {
      await onSave({
        modulo: "pelvica", tipo: text("tipo") as AssessmentKind,
        schema_versao: 2, dados: details,
      }, draftId.current);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return <form ref={formRef} className="form-stack pelvic-form pelvic-wizard" noValidate onInput={changed} onChange={changed} onSubmit={(e) => void finish(e)}>
    <h3>Nova avaliação — Fisioterapia Pélvica</h3>
    <p className="muted">Preencha por etapas. Os dados parciais são salvos no banco antes de avançar.</p>
    <div className="reab-wizard-heading"><strong>Etapa {step + 1} de 5 — {stepNames[step]}</strong><span>{Math.round((step + 1) / 5 * 100)}%</span></div>
    <div className="reab-wizard-progress" aria-label={`Etapa ${step + 1} de 5`}>
      {stepNames.map((name, i) => <span key={name} className={i <= step ? "active" : ""} />)}
    </div>
    <section className="reab-wizard-step" hidden={step !== 0}>
    <label>Tipo de registro
      <select name="tipo" defaultValue="avaliacao_inicial" required>
        <option value="avaliacao_inicial">Avaliação inicial</option>
        <option value="reavaliacao">Reavaliação</option>
        <option value="evolucao">Evolução</option>
      </select>
    </label>
    <label>Queixa principal
      <textarea name="queixa_principal" required minLength={1} maxLength={2000} rows={3} />
    </label>
    <div className="form-grid">
      <label>Dor atual (0–10)
        <input name="dor_atual" type="number" min="0" max="10" step="1" />
      </label>
      <label>Percepção da paciente
        <select name="percepcao_paciente" defaultValue="">
          <option value="">Não informada</option>
          <option value="melhorou">Melhorou</option>
          <option value="igual">Permaneceu igual</option>
          <option value="piorou">Piorou</option>
        </select>
      </label>
    </div>
    </section>
    <section className="reab-wizard-step" hidden={step !== 1}>
    <fieldset className="pelvic-fieldset">
      <legend>Sintomas relatados</legend>
      <div className="pelvic-checkboxes">{symptoms.map(({id,label}) => <label key={id}><input type="checkbox" name="sintomas" value={id} /> {label}</label>)}</div>
    </fieldset>
    <div className="form-grid">
      <label>Gestações (quantidade)<input name="gestacoes" type="number" step="1" min="0" max="30" /></label>
      <label>Partos (quantidade)<input name="partos" type="number" step="1" min="0" max="30" /></label>
    </div>
    <label>Cirurgias pélvicas relatadas<textarea name="cirurgias_pelvicas" maxLength={2000} rows={2} /></label>
    <label>Medicações relevantes relatadas<textarea name="medicamentos_relevantes" maxLength={2000} rows={2} /></label>
    </section>
    <section className="reab-wizard-step" hidden={step !== 2}>
    <div className="form-grid">
      <label>Força do assoalho pélvico — Oxford (0–5) <small>[validar escala]</small>
        <input name="forca_oxford" type="number" min="0" max="5" step="1" />
      </label>
      <label>Avaliação funcional do assoalho pélvico
        <textarea name="avaliacao_assoalho_pelvico" maxLength={2000} rows={2} />
      </label>
    </div>
    <fieldset className="pelvic-fieldset">
      <legend>ICIQ-SF — itens numéricos <small>[validar versão e aplicação]</small></legend>
      <p className="muted">Preencha somente valores obtidos do instrumento apropriado. O total é calculado pela API, sem diagnóstico automático.</p>
      <div className="form-grid">
        <label>Frequência (0–5)<input name="iciq_frequencia" type="number" min="0" max="5" step="1" /></label>
        <label>Quantidade (0, 2, 4 ou 6)<select name="iciq_quantidade" defaultValue=""><option value="">Não informado</option>{[0,2,4,6].map(v => <option key={v} value={v}>{v}</option>)}</select></label>
        <label>Interferência (0–10)<input name="iciq_interferencia" type="number" min="0" max="10" step="1" /></label>
      </div>
    </fieldset>
    </section>
    <section className="reab-wizard-step" hidden={step !== 3}>
    <fieldset className="pelvic-fieldset">
      <legend>Diário miccional — resumo registrado pelo profissional</legend>
      <p className="muted">A paciente preenche o diário fora do sistema. Registre aqui somente o resumo dos dados apresentados.</p>
      <div className="form-grid">
        <label>Data inicial<input name="diario_inicio" type="date" /></label>
        <label>Data final<input name="diario_fim" type="date" /></label>
        <label>Ingestão média (mL/dia)<input name="ingestao_media_ml" type="number" min="0" max="20000" step="1" /></label>
        <label>Micções por dia<input name="miccoes_por_dia" type="number" min="0" max="50" step="0.1" /></label>
        <label>Noctúria por noite<input name="nocturia_por_noite" type="number" min="0" max="30" step="0.1" /></label>
        <label>Perdas por dia<input name="perdas_por_dia" type="number" min="0" max="50" step="0.1" /></label>
        <label>Urgências por dia<input name="episodios_urgencia_por_dia" type="number" min="0" max="50" step="0.1" /></label>
      </div>
      <label>Situações das perdas<textarea name="situacoes_perdas" rows={2} maxLength={1000}/></label>
      <label>Observações do diário<textarea name="diario_observacoes" rows={2} maxLength={2000}/></label>
    </fieldset>
    </section>
    <section className="reab-wizard-step" hidden={step !== 4}>
    <label>Observações clínicas<textarea name="observacoes" rows={3} maxLength={4000}/></label>
    <label>Plano / conduta registrada<textarea name="plano" rows={3} maxLength={4000}/></label>
    </section>
    {hydration && <p role="status" className="muted">Carregando rascunho...</p>}
    {!hydration && !demo && <p role="status" className="reab-wizard-save">{pending ? "Salvando rascunho..." : draftError ? `Erro ao salvar: ${draftError}` : dirty ? "Alterações ainda não salvas" : saved ? "Rascunho salvo no banco" : "O rascunho será salvo ao preencher"}</p>}
    {demo && <p className="muted">Modo demonstração: não armazena rascunhos no banco.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="reab-wizard-actions">
      <button type="button" className="secondary" disabled={step === 0 || hydration || pending || saving} onClick={() => setStep(s => Math.max(0, s - 1))}>Anterior</button>
      {step < 4 ? <button type="button" className="primary" disabled={hydration || pending || saving} onClick={() => void advance()}>Salvar e próximo</button>
        : <button type="submit" className="primary" disabled={hydration || pending || saving}>{saving ? "Finalizando..." : "Finalizar avaliação pélvica"}</button>}
    </div>
  </form>;
}
