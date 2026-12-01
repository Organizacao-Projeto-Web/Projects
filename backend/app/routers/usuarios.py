from typing import List
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from app.core.database import get_db
from app.core.dependencies import obter_usuario_atual
from app.core.security import gerar_hash_senha
from app.models.clinic import ClinicaModel
from app.models.user import UsuarioModel
from app.schemas.user import (
    PrimeiroCadastro,
    PrimeiroCadastroResponse,
    UsuarioCreate,
    UsuarioUpdate,
    UsuarioResponse,
)
from app.core.rate_limit import limiter

router = APIRouter()


@router.post(
    "/api/cadastro",
    response_model=PrimeiroCadastroResponse,
    status_code=status.HTTP_201_CREATED,
)
@limiter.limit("3/minute")
def primeiro_cadastro(
    request: Request,
    cadastro: PrimeiroCadastro,
    db: Session = Depends(get_db),
):
    if (
        db.query(UsuarioModel)
        .filter(UsuarioModel.email == cadastro.responsavel.email)
        .first()
    ):
        raise HTTPException(
            status_code=400,
            detail="E-mail já cadastrado no sistema.",
        )

    if (
        db.query(ClinicaModel)
        .filter(ClinicaModel.cnpj == cadastro.clinica.cnpj)
        .first()
    ):
        raise HTTPException(
            status_code=400,
            detail="CNPJ já cadastrado no sistema.",
        )

    try:
        nova_clinica = ClinicaModel(
            nome=cadastro.clinica.nome,
            cnpj=cadastro.clinica.cnpj,
        )
        db.add(nova_clinica)

        # Obtém o ID da clínica sem confirmar a transação.
        db.flush()

        novo_responsavel = UsuarioModel(
            nome=cadastro.responsavel.nome,
            email=cadastro.responsavel.email,
            whatsapp=cadastro.responsavel.whatsapp,
            senha_hash=gerar_hash_senha(cadastro.responsavel.senha),
            crefito=cadastro.responsavel.crefito,
            cargo="admin",
            clinica_id=nova_clinica.id,
        )

        db.add(novo_responsavel)

        db.commit()

        db.refresh(nova_clinica)
        db.refresh(novo_responsavel)

        return {
            "clinica": nova_clinica,
            "responsavel": novo_responsavel,
        }

    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="Não foi possível concluir o cadastro.",
        )


@router.post(
    "/api/usuarios",
    response_model=UsuarioResponse,
    status_code=status.HTTP_201_CREATED,
)
def criar_usuario(
    usuario: UsuarioCreate,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    if usuario_atual.cargo != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas administradores podem criar usuários.",
        )

    if usuario.cargo == "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Não é permitido criar outro administrador.",
        )

    if db.query(UsuarioModel).filter(UsuarioModel.email == usuario.email).first():
        raise HTTPException(
            status_code=400,
            detail="E-mail já cadastrado no sistema.",
        )

    novo_usuario = UsuarioModel(
        nome=usuario.nome,
        email=usuario.email,
        whatsapp=usuario.whatsapp,
        senha_hash=gerar_hash_senha(usuario.senha),
        crefito=usuario.crefito,
        cargo=usuario.cargo,
        clinica_id=usuario_atual.clinica_id,
    )

    try:
        db.add(novo_usuario)
        db.commit()
        db.refresh(novo_usuario)
        return novo_usuario
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="Não foi possível criar o usuário.",
        )


@router.get("/api/usuarios/equipe", response_model=List[UsuarioResponse])
def listar_equipe_admin(
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    if usuario_atual.cargo != "admin":
        raise HTTPException(
            status_code=403, detail="Acesso exclusivo do administrador."
        )
    return (
        db.query(UsuarioModel)
        .filter(UsuarioModel.clinica_id == usuario_atual.clinica_id)
        .order_by(UsuarioModel.nome.asc())
        .all()
    )


@router.patch("/api/usuarios/{usuario_id}", response_model=UsuarioResponse)
def editar_usuario(
    usuario_id: int,
    dados: UsuarioUpdate,
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    if usuario_atual.cargo != "admin":
        raise HTTPException(
            status_code=403, detail="Acesso exclusivo do administrador."
        )

    usuario = (
        db.query(UsuarioModel)
        .filter(
            UsuarioModel.id == usuario_id,
            UsuarioModel.clinica_id == usuario_atual.clinica_id,
        )
        .first()
    )
    if usuario is None:
        raise HTTPException(status_code=404, detail="Usuário não encontrado.")

    alteracoes = dados.model_dump(exclude_unset=True)
    if not alteracoes:
        raise HTTPException(status_code=422, detail="Informe pelo menos um campo.")
    if any(
        valor is None
        for campo, valor in alteracoes.items()
        if campo in ("nome", "email", "cargo", "ativo")
    ):
        raise HTTPException(
            status_code=422, detail="Campo obrigatório não pode ser nulo."
        )

    # Nunca modificar o cargo de um admin, nem desativar a própria conta.
    if usuario.cargo == "admin" and ("cargo" in alteracoes or "ativo" in alteracoes):
        raise HTTPException(
            status_code=403,
            detail="Não é permitido alterar cargo ou situação de administrador.",
        )
    if usuario.id == usuario_atual.id and alteracoes.get("ativo") is False:
        raise HTTPException(
            status_code=403, detail="Não é permitido desativar a própria conta."
        )

    if "email" in alteracoes:
        alteracoes["email"] = str(alteracoes["email"])
        outro = (
            db.query(UsuarioModel)
            .filter(
                UsuarioModel.email == alteracoes["email"], UsuarioModel.id != usuario_id
            )
            .first()
        )
        if outro is not None:
            raise HTTPException(
                status_code=409, detail="E-mail já cadastrado no sistema."
            )

    for campo, valor in alteracoes.items():
        setattr(usuario, campo, valor)
    try:
        db.commit()
        db.refresh(usuario)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="Não foi possível atualizar o usuário."
        )
    return usuario


@router.get("/api/usuarios/me", response_model=UsuarioResponse)
def obter_meu_perfil(usuario_atual: UsuarioModel = Depends(obter_usuario_atual)):
    return usuario_atual


@router.get(
    "/api/usuarios/profissionais",
    response_model=List[UsuarioResponse],
)
def listar_profissionais(
    db: Session = Depends(get_db),
    usuario_atual: UsuarioModel = Depends(obter_usuario_atual),
):
    query = db.query(UsuarioModel).filter(
        UsuarioModel.clinica_id == usuario_atual.clinica_id,
        UsuarioModel.ativo.is_(True),
        UsuarioModel.cargo.in_(["fisioterapeuta", "admin"]),
    )

    if usuario_atual.cargo == "fisioterapeuta":
        query = query.filter(UsuarioModel.id == usuario_atual.id)

    return query.order_by(UsuarioModel.nome.asc()).all()
