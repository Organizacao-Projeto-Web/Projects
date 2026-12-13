from typing import List
from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from app.core.database import get_db
from app.core.dependencies import obter_usuario_atual
from app.models.patient import PacienteModel
from app.models.user import UsuarioModel
from app.models.appointment import AgendamentoModel
from app.schemas.appointment import (
    AgendamentoCreate,
    AgendamentoResponse,
    AgendamentoStatusUpdate,
)

router = APIRouter()


@router.post(
    "/api/agendamentos",
    response_model=AgendamentoResponse,
    status_code=status.HTTP_201_CREATED,
)
def criar_agendamento(
    agendamento: AgendamentoCreate,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    paciente = (
        db.query(PacienteModel)
        .filter(
            PacienteModel.id == agendamento.paciente_id,
            PacienteModel.clinica_id == usuario_atual.clinica_id,
        )
        .first()
    )

    if not paciente:
        raise HTTPException(
            status_code=404,
            detail="Paciente não encontrado.",
        )

    profissional = (
        db.query(UsuarioModel)
        .filter(
            UsuarioModel.id == agendamento.profissional_id,
            UsuarioModel.clinica_id == usuario_atual.clinica_id,
            UsuarioModel.ativo.is_(True),
        )
        .first()
    )

    if not profissional:
        raise HTTPException(
            status_code=404,
            detail="Profissional não encontrado.",
        )

    if profissional.cargo not in ("fisioterapeuta", "admin"):
        raise HTTPException(
            status_code=400,
            detail="O usuário selecionado não pode receber agendamentos clínicos.",
        )

    if usuario_atual.cargo == "fisioterapeuta" and profissional.id != usuario_atual.id:
        raise HTTPException(
            status_code=403,
            detail="O fisioterapeuta só pode criar agendamentos para si mesmo.",
        )

    inicio_novo = agendamento.data_hora
    # Não aceitar datas com fuso horário no payload
    if (
        inicio_novo.tzinfo is not None
        and inicio_novo.tzinfo.utcoffset(inicio_novo) is not None
    ):
        raise HTTPException(
            status_code=422,
            detail="Informe data e hora local, sem fuso horário.",
        )

    # Horário local da Bahia (UTC-3)
    agora = datetime.now(timezone(timedelta(hours=-3))).replace(tzinfo=None)

    if inicio_novo < agora:
        raise HTTPException(
            status_code=422,
            detail="Não é permitido criar agendamentos em datas ou horários passados.",
        )

    fim_novo = inicio_novo + timedelta(minutes=agendamento.duracao_minutos)

    # Serializa as reservas do mesmo profissional no MySQL (InnoDB).
    # O lock permanece até commit/rollback e impede que duas requisições
    # simultâneas validem o mesmo horário antes de gravar.
    db.query(UsuarioModel.id).filter(
        UsuarioModel.id == profissional.id,
        UsuarioModel.clinica_id == usuario_atual.clinica_id,
    ).with_for_update().one()

    agendamentos_existentes = (
        db.query(AgendamentoModel)
        .filter(
            AgendamentoModel.profissional_id == profissional.id,
            AgendamentoModel.clinica_id == usuario_atual.clinica_id,
            AgendamentoModel.status != "cancelado",
        )
        # Leitura atual (locking read): não utiliza um snapshot antigo da
        # transação REPEATABLE READ iniciado ao consultar paciente/usuário.
        .with_for_update()
        .all()
    )

    for existente in agendamentos_existentes:
        inicio_existente = existente.data_hora
        fim_existente = inicio_existente + timedelta(minutes=existente.duracao_minutos)

        if inicio_novo < fim_existente and fim_novo > inicio_existente:
            raise HTTPException(
                status_code=409,
                detail="Já existe um agendamento para este profissional nesse horário.",
            )

    novo_agendamento = AgendamentoModel(
        paciente_id=paciente.id,
        profissional_id=profissional.id,
        clinica_id=usuario_atual.clinica_id,
        data_hora=agendamento.data_hora,
        duracao_minutos=agendamento.duracao_minutos,
        status="agendado",
        observacoes=agendamento.observacoes,
    )

    try:
        db.add(novo_agendamento)
        db.commit()
        db.refresh(novo_agendamento)
        return novo_agendamento
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="Não foi possível criar o agendamento.",
        )


@router.get(
    "/api/agendamentos",
    response_model=List[AgendamentoResponse],
)
def listar_agendamentos(
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    query = db.query(AgendamentoModel).filter(
        AgendamentoModel.clinica_id == usuario_atual.clinica_id
    )

    if usuario_atual.cargo == "fisioterapeuta":
        query = query.filter(AgendamentoModel.profissional_id == usuario_atual.id)

    return query.order_by(AgendamentoModel.data_hora.asc()).all()


@router.patch(
    "/api/agendamentos/{agendamento_id}/status",
    response_model=AgendamentoResponse,
)
def atualizar_status_agendamento(
    agendamento_id: int,
    dados: AgendamentoStatusUpdate,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    query = db.query(AgendamentoModel).filter(
        AgendamentoModel.id == agendamento_id,
        AgendamentoModel.clinica_id == usuario_atual.clinica_id,
    )

    if usuario_atual.cargo == "fisioterapeuta":
        query = query.filter(AgendamentoModel.profissional_id == usuario_atual.id)

    agendamento = query.first()

    if not agendamento:
        raise HTTPException(
            status_code=404,
            detail="Agendamento não encontrado.",
        )

    if dados.status == agendamento.status:
        return agendamento

    if agendamento.status != "agendado":
        raise HTTPException(
            status_code=409,
            detail="Este agendamento já foi finalizado ou cancelado.",
        )

    if dados.status == "agendado":
        raise HTTPException(
            status_code=409,
            detail="Não é permitido reabrir um agendamento.",
        )

    if dados.status == "realizado" and usuario_atual.cargo == "recepcao":
        raise HTTPException(
            status_code=403,
            detail="A recepção não pode concluir atendimentos.",
        )

    agendamento.status = dados.status

    db.commit()
    db.refresh(agendamento)

    return agendamento
