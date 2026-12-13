import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AssessmentKind, ClinicalAssessmentInput, RehabilitationRegion, RehabilitationV2Data, RehabilitationMeasureV2, RehabilitationExerciseV2 } from "../../lib/types";
import { api } from "../../lib/api";
import "./PelvicAssessment.css";

export const rehabilitationRegions: { value: RehabilitationRegion; label: string }[] = [
  { value: "cervical", label: "Cervical" }, { value: "ombro", label: "Ombro" },
  { value: "cotovelo", label: "Cotovelo" }, { value: "punho_mao", label: "Punho / mão" },
  { value: "coluna", label: "Coluna" }, { value: "quadril", label: "Quadril" },
  { value: "joelho", label: "Joelho" }, { value: "tornozelo_pe", label: "Tornozelo / pé" },
  { value: "outra", label: "Outra região" },
];
export const rehabilitationRegionNames = Object.fromEntries(rehabilitationRegions.map(x => [x.value, x.label])) as Record<RehabilitationRegion, string>;

const steps = ["Informações iniciais", "Histórico e limitações", "Avaliação funcional", "Exercícios e evolução", "Plano e finalização"];
type Fields = Record<string, string | string[]>;
function readFields(form: HTMLFormElement): Fields {
  const result: Fields = {};
  for (const el of Array.from(form.elements)) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || !el.name) continue;
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      if (!Array.isArray(result[el.name])) result[el.name] = [];
      if (el.checked) (result[el.name] as string[]).push(el.value);
    } else result[el.name] = el.value;
  }
  return result;
}
function fillFields(form: HTMLFormElement, fields: Fields) {
  for (const el of Array.from(form.elements)) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || !el.name) continue;
    const value = fields[el.name];
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = Array.isArray(value) && value.includes(el.value);
    else if (typeof value === "string") el.value = value;
  }
}
function idsFromDraft(value: string | string[] | undefined, limit: number): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(v => Number(v)).filter(n => Number.isSafeInteger(n) && n > 0))].slice(0, limit);
}

export function RehabilitationForm({ onSave, saving, patientId, demo, initialDraftId = null }: {
  onSave: (data: ClinicalAssessmentInput, draftId?: number | null) => Promise<void>;
  saving: boolean;
  patientId: number;
  demo: boolean;
  initialDraftId?: number | null;
}) {
  const [measureRows, setMeasureRows] = useState<number[]>([]);
  const [exerciseRows, setExerciseRows] = useState<number[]>([]);
  const [nextId, setNextId] = useState(1);
  const [error, setError] = useState("");
  const [draftError, setDraftError] = useState("");
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const draftId = useRef<number | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const restoring = useRef(true);
  const restoreSnapshot = useRef<Fields | null>(null);
  const changeNumber = useRef(0);

  // Mantém linhas dinâmicas de medidas/exercícios e seus IDs no rascunho.
  useLayoutEffect(() => {
    if (restoreSnapshot.current && formRef.current) {
      fillFields(formRef.current, restoreSnapshot.current);
      restoreSnapshot.current = null;
      restoring.current = false;
      setLoading(false);
    }
  }, [measureRows, exerciseRows]);

  useEffect(() => {
    let active = true;
    restoring.current = true;
    setLoading(true);
    setDraftError("");
    draftId.current = null;
    async function restore() {
      try {
        if (!demo) {
          const drafts = await api.clinicalDrafts(patientId, "reabilitacao");
          if (!active) return;
          const draft = initialDraftId === null ? drafts[0] : drafts.find(item => item.id === initialDraftId);
          if (initialDraftId !== null && !draft) throw new Error("Rascunho solicitado não encontrado ou sem permissão.");
          if (draft) {
            draftId.current = draft.id;
            const fields = draft.dados as Fields;
            const measures = idsFromDraft(fields.__medidas_ids, 12);
            const exercises = idsFromDraft(fields.__exercicios_ids, 20);
            setNextId(Math.max(0, ...measures, ...exercises) + 1);
            restoreSnapshot.current = fields;
            setMeasureRows(measures);
            setExerciseRows(exercises);
            setStep(Math.min(steps.length - 1, Math.max(0, Number(fields.__etapa ?? 0) || 0)));
            setSaved(true);
            // Quando não há linhas ou os arrays não mudam, a restauração também precisa ocorrer.
            if (measures.length === 0 && exercises.length === 0 && formRef.current) {
              fillFields(formRef.current, fields);
              restoreSnapshot.current = null;
            }
          }
        }
      } catch (cause) {
        if (active) setDraftError((cause as Error).message);
      } finally {
        if (active && !restoreSnapshot.current) { restoring.current = false; setLoading(false); }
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
    snapshot.__medidas_ids = measureRows.map(String);
    snapshot.__exercicios_ids = exerciseRows.map(String);
    const version = changeNumber.current;
    setPending(true);
    setSaved(false);
    const operation = queue.current.catch(() => undefined).then(async () => {
      const payload = { modulo: "reabilitacao" as const,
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
  async function navigateStep(direction: -1 | 1) {
    if (debounce.current) clearTimeout(debounce.current);
    setError("");
    const target = Math.min(steps.length - 1, Math.max(0, step + direction));
    try { await persist(target); setStep(target); }
    catch { setError("Não foi possível salvar o rascunho. Tente novamente."); }
  }


  // Salva também operações de adicionar/remover linhas depois da atualização do React.
  useEffect(() => {
    if (!restoring.current) changed();
    // Apenas mudanças nas listas, não alterações dos campos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureRows, exerciseRows]);

  function addMeasure() {
    if (measureRows.length >= 12) return;
    setMeasureRows(rows => [...rows, nextId]); setNextId(n => n + 1);
  }
  function addExercise() {
    if (exerciseRows.length >= 20) return;
    setExerciseRows(rows => [...rows, nextId]); setNextId(n => n + 1);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step !== 4 || loading || pending || saving) return;
    if (debounce.current) clearTimeout(debounce.current);
    try { if (!demo) await persist(); }
    catch { setError("Não foi possível salvar o rascunho. Tente novamente."); return; }
    const formEl = formRef.current;
    if (!formEl) return;
    const form = new FormData(formEl);
    const get = (field: string) => String(form.get(field) ?? "").trim();
    const optional = (field: string) => get(field) || null;
    const numeric = (field: string) => get(field) === "" ? null : Number(get(field));
    setError("");
    if (!get("queixa_principal")) { setStep(0); setError("Informe a queixa principal antes de finalizar."); return; }
    const invalid = Array.from(formEl.elements).find(el =>
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && !el.validity.valid);
    if (invalid instanceof HTMLElement) {
      const section = invalid.closest(".reab-wizard-step");
      if (section) setStep(Array.from(formEl.querySelectorAll(".reab-wizard-step")).indexOf(section));
      setError("Revise os campos obrigatórios e seus limites."); return;
    }
    const medidas: RehabilitationMeasureV2[] = measureRows.map(id => ({
      regiao: get(`regiao_${id}`) as RehabilitationRegion,
      movimento: optional(`movimento_${id}`),
      amplitude_graus: numeric(`amplitude_${id}`),
      forca_manual: numeric(`forca_${id}`),
      observacoes: optional(`medida_obs_${id}`),
    }));
    if (medidas.some(m => m.amplitude_graus === null && m.forca_manual === null)) {
      setError("Preencha amplitude ou força em cada medida funcional, ou remova a linha."); return;
    }
    const exercicios: RehabilitationExerciseV2[] = exerciseRows.map(id => ({
      nome: get(`exercicio_${id}`),
      series: numeric(`series_${id}`),
      repeticoes: numeric(`repeticoes_${id}`),
      observacoes: optional(`exercicio_obs_${id}`),
    }));
    if (exercicios.some(e => !e.nome)) { setError("Informe o nome de cada exercício, ou remova a linha."); return; }
    const dados: RehabilitationV2Data = {
      queixa_principal: optional("queixa_principal"), dor_atual: numeric("dor_atual"),
      percepcao_paciente: optional("percepcao_paciente") as RehabilitationV2Data["percepcao_paciente"],
      observacoes: optional("observacoes"), plano: optional("plano"),
      diagnostico_informado: optional("diagnostico_informado"),
      lesao_cirurgia_relatada: optional("lesao_cirurgia_relatada"),
      data_lesao_cirurgia: optional("data_lesao_cirurgia"),
      limitacoes_funcionais: optional("limitacoes_funcionais"),
      objetivos_paciente: optional("objetivos_paciente"),
      medidas: medidas.length ? medidas : null,
      testes_funcionais: optional("testes_funcionais"),
      exercicios: exercicios.length ? exercicios : null,
      evolucao_sessao: optional("evolucao_sessao"),
      meta_autonomia: optional("meta_autonomia"), criterios_alta: optional("criterios_alta"),
    };
    try {
      await onSave({ modulo: "reabilitacao", tipo: get("tipo") as AssessmentKind, schema_versao: 2, dados }, draftId.current);
    } catch (err) { setError((err as Error).message); }
  }

  return <form ref={formRef} className="form-stack pelvic-form pelvic-wizard" noValidate onInput={changed} onChange={changed} onSubmit={e => void submit(e)}>
    <h3>Nova avaliação — Reabilitação</h3>
    <p className="muted">Registro realizado pelo fisioterapeuta. Os dados são salvos por etapas; medidas e testes não geram diagnóstico automático.</p>
    <div className="reab-wizard-heading"><strong>Etapa {step + 1} de 5 — {steps[step]}</strong><span>{Math.round((step + 1) / 5 * 100)}%</span></div>
    <div className="reab-wizard-progress" aria-label={`Etapa ${step + 1} de 5`}>{steps.map((name, i) => <span key={name} className={i <= step ? "active" : ""} />)}</div>
    <section className="reab-wizard-step" hidden={step !== 0}>
    <label>Tipo de registro<select name="tipo" defaultValue="avaliacao_inicial" required>
      <option value="avaliacao_inicial">Avaliação inicial</option><option value="reavaliacao">Reavaliação</option><option value="evolucao">Evolução</option>
    </select></label>
    <label>Queixa principal<textarea name="queixa_principal" required minLength={1} maxLength={2000} rows={2}/></label>
    <div className="form-grid">
      <label>Dor atual (0–10)<input name="dor_atual" type="number" min="0" max="10" step="1" /></label>
      <label>Percepção da paciente<select name="percepcao_paciente" defaultValue="">
        <option value="">Não informada</option><option value="melhorou">Melhorou</option><option value="igual">Igual</option><option value="piorou">Piorou</option>
      </select></label>
    </div>
    </section>
    <section className="reab-wizard-step" hidden={step !== 1}>
    <label>Diagnóstico clínico/funcional informado<textarea name="diagnostico_informado" rows={2} maxLength={2000}/></label>
    <div className="form-grid">
      <label>Lesão ou cirurgia relatada<textarea name="lesao_cirurgia_relatada" rows={2} maxLength={2000}/></label>
      <label>Data da lesão/cirurgia (se informada)<input name="data_lesao_cirurgia" type="date" /></label>
    </div>
    <label>Limitações funcionais<textarea name="limitacoes_funcionais" rows={2} maxLength={2000}/></label>
    <label>Objetivos funcionais relatados pela paciente<textarea name="objetivos_paciente" rows={2} maxLength={2000}/></label>
    </section>
    <section className="reab-wizard-step" hidden={step !== 2}>
    <fieldset className="pelvic-fieldset">
      <legend>Medidas funcionais por região <small>[validar métodos de avaliação]</small></legend>
      {measureRows.map((id, i) => <div key={id} className="panel" style={{ marginBottom: 12 }}>
        <div className="section-heading"><h4>Medida {i + 1}</h4><button type="button" className="secondary" onClick={() => setMeasureRows(v => v.filter(k => k !== id))}>Remover</button></div>
        <div className="form-grid">
          <label>Região<select name={`regiao_${id}`} defaultValue="ombro" required>{rehabilitationRegions.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}</select></label>
          <label>Movimento / teste<input name={`movimento_${id}`} maxLength={120} placeholder="Ex.: flexão" /></label>
          <label>Amplitude (graus)<input name={`amplitude_${id}`} type="number" min="-360" max="360" step="any" /></label>
          <label>Força manual (0–5)<input name={`forca_${id}`} type="number" min="0" max="5" step="1" /></label>
        </div>
        <label>Observações<input name={`medida_obs_${id}`} maxLength={500} /></label>
      </div>)}
      <button type="button" className="secondary" disabled={measureRows.length >= 12} onClick={addMeasure}>Adicionar medida</button>
    </fieldset>
    <label>Testes funcionais realizados <small>[indicar método e resultado informado]</small><textarea name="testes_funcionais" rows={2} maxLength={2000}/></label>
    </section>
    <section className="reab-wizard-step" hidden={step !== 3}>
    <fieldset className="pelvic-fieldset">
      <legend>Exercícios prescritos / registrados</legend>
      {exerciseRows.map((id, i) => <div key={id} className="panel" style={{ marginBottom: 12 }}>
        <div className="section-heading"><h4>Exercício {i + 1}</h4><button type="button" className="secondary" onClick={() => setExerciseRows(v => v.filter(k => k !== id))}>Remover</button></div>
        <label>Nome do exercício<input name={`exercicio_${id}`} required maxLength={150} /></label>
        <div className="form-grid">
          <label>Séries<input name={`series_${id}`} type="number" min="1" max="30" step="1" /></label>
          <label>Repetições<input name={`repeticoes_${id}`} type="number" min="1" max="300" step="1" /></label>
        </div>
        <label>Observações<input name={`exercicio_obs_${id}`} maxLength={500} /></label>
      </div>)}
      <button type="button" className="secondary" disabled={exerciseRows.length >= 20} onClick={addExercise}>Adicionar exercício</button>
    </fieldset>
    <label>Evolução observada nesta sessão<textarea name="evolucao_sessao" rows={3} maxLength={4000}/></label>
    </section>
    <section className="reab-wizard-step" hidden={step !== 4}>
    <label>Meta de autonomia<textarea name="meta_autonomia" rows={2} maxLength={2000}/></label>
    <label>Critérios de alta previstos<textarea name="criterios_alta" rows={2} maxLength={2000}/></label>
    <label>Observações gerais<textarea name="observacoes" rows={2} maxLength={4000}/></label>
    <label>Plano de tratamento<textarea name="plano" rows={3} maxLength={4000}/></label>
    </section>
    {loading && <p role="status" className="muted">Carregando rascunho...</p>}
    {!loading && !demo && <p role="status" className="reab-wizard-save">{pending ? "Salvando rascunho..." : draftError ? `Erro no rascunho: ${draftError}` : dirty ? "Alterações ainda não salvas" : saved ? "Rascunho salvo no banco" : "O rascunho será salvo ao preencher"}</p>}
    {demo && <p className="muted">Modo demonstração: não armazena rascunhos no banco.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="reab-wizard-actions">
      <button type="button" className="secondary" disabled={step === 0 || loading || pending || saving} onClick={() => void navigateStep(-1)}>Anterior</button>
      {step < 4 ? <button type="button" className="primary" disabled={loading || pending || saving} onClick={() => void navigateStep(1)}>Salvar e próximo</button> :
        <button className="primary" type="submit" disabled={loading || pending || saving}>{saving ? "Finalizando..." : "Finalizar avaliação"}</button>}
    </div>
  </form>;
}
