from typing import List
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from app.core.database import get_db
from app.core.dependencies import obter_usuario_atual
from app.models.patient import PacienteModel
from app.models.user import UsuarioModel
from app.schemas.patient import PacienteCreate, PacienteResponse, PacienteUpdate

router = APIRouter()


@router.post(
    "/api/pacientes",
    response_model=PacienteResponse,
    status_code=status.HTTP_201_CREATED,
)
def criar_paciente(
    paciente: PacienteCreate,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    try:
        novo_paciente = PacienteModel(
            nome=paciente.nome,
            cpf=paciente.cpf,
            data_nascimento=paciente.data_nascimento,
            telefone=paciente.telefone,
            clinica_id=usuario_atual.clinica_id,
        )
        db.add(novo_paciente)
        db.commit()
        db.refresh(novo_paciente)
        return novo_paciente
    except IntegrityError as exc:
        db.rollback()

        if getattr(exc.orig, "args", (None,))[
            0
        ] == 1062 and "uq_pacientes_clinica_cpf" in str(exc.orig):
            raise HTTPException(
                status_code=400,
                detail="Já existe paciente com este CPF nesta clínica.",
            )

        raise HTTPException(
            status_code=400,
            detail="Não foi possível cadastrar a paciente. Confira os dados informados.",
        )


@router.get("/api/pacientes", response_model=List[PacienteResponse])
def listar_pacientes(
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    return (
        db.query(PacienteModel)
        .filter(PacienteModel.clinica_id == usuario_atual.clinica_id)
        .all()
    )


@router.get(
    "/api/pacientes/{paciente_id}",
    response_model=PacienteResponse,
)
def obter_paciente(
    paciente_id: int,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    paciente = (
        db.query(PacienteModel)
        .filter(
            PacienteModel.id == paciente_id,
            PacienteModel.clinica_id == usuario_atual.clinica_id,
        )
        .first()
    )

    if not paciente:
        raise HTTPException(
            status_code=404,
            detail="Paciente não encontrado.",
        )

    return paciente


@router.patch(
    "/api/pacientes/{paciente_id}",
    response_model=PacienteResponse,
)
def atualizar_paciente(
    paciente_id: int,
    dados: PacienteUpdate,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    paciente = (
        db.query(PacienteModel)
        .filter(
            PacienteModel.id == paciente_id,
            PacienteModel.clinica_id == usuario_atual.clinica_id,
        )
        .first()
    )

    if not paciente:
        raise HTTPException(
            status_code=404,
            detail="Paciente não encontrado.",
        )

    alteracoes = dados.model_dump(exclude_unset=True)

    if "nome" in alteracoes and alteracoes["nome"] is None:
        raise HTTPException(
            status_code=422,
            detail="O nome da paciente não pode ser nulo.",
        )

    for campo, valor in alteracoes.items():
        setattr(paciente, campo, valor)

    try:
        db.commit()
        db.refresh(paciente)

    except IntegrityError as exc:
        db.rollback()

        if getattr(exc.orig, "args", (None,))[
            0
        ] == 1062 and "uq_pacientes_clinica_cpf" in str(exc.orig):
            raise HTTPException(
                status_code=409,
                detail="Já existe paciente com este CPF nesta clínica.",
            )

        raise HTTPException(
            status_code=409,
            detail="Não foi possível atualizar a paciente. Confira os dados informados.",
        )

    return paciente
