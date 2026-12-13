from datetime import datetime, timedelta, timezone
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.email import EmailEnvioError, enviar_codigo_recuperacao
from app.core.security import (
    ALGORITHM,
    HASH_SENHA_FICTICIA,
    SECRET_KEY,
    HASH_SENHA_FICTICIA,
    criar_token_acesso,
    gerar_codigo_recuperacao,
    gerar_hash_codigo_recuperacao,
    gerar_hash_senha,
    verificar_codigo_recuperacao,
    verificar_senha,
)
from app.models.user import UsuarioModel
from app.models.password_reset_code import PasswordResetCodeModel
from app.schemas.password_reset import (
    MensagemRecuperacaoResponse,
    SolicitarRecuperacaoSenhaRequest,
    TokenRedefinicaoSenhaResponse,
    VerificarCodigoRecuperacaoRequest,
    RedefinirSenhaRequest,
)
from app.schemas.user import Token
from app.core.rate_limit import limiter, login_strategy, LIMITE_LOGIN_CONTA

router = APIRouter()


@router.post("/api/auth/login", response_model=Token)
@limiter.limit("20/minute")
def login(
    request: Request,
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
):
    email = form_data.username.strip().lower()

    usuario = db.query(UsuarioModel).filter(UsuarioModel.email == email).first()

    # Executa bcrypt mesmo quando o e-mail não existe.
    hash_para_verificar = (
        usuario.senha_hash if usuario is not None else HASH_SENHA_FICTICIA
    )

    senha_valida = (
        verificar_senha(form_data.password, hash_para_verificar) and usuario is not None
    )

    if not senha_valida:
        # Bloqueia novas tentativas inválidas após cinco falhas.
        if not login_strategy.test(LIMITE_LOGIN_CONTA, "login", email):
            raise HTTPException(
                status_code=429,
                detail="Muitas tentativas de login. Tente novamente em alguns minutos.",
            )

        login_strategy.hit(LIMITE_LOGIN_CONTA, "login", email)

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="E-mail ou senha incorretos.",
        )

    if not usuario.ativo:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário inativo.",
        )

    access_token = criar_token_acesso(data={"sub": usuario.email})

    return {
        "access_token": access_token,
        "token_type": "bearer",
    }


@router.post(
    "/api/auth/recuperacao-senha/solicitar",
    response_model=MensagemRecuperacaoResponse,
)
@limiter.limit("5/minute")
def solicitar_recuperacao_senha(
    request: Request,
    dados: SolicitarRecuperacaoSenhaRequest,
    db: Session = Depends(get_db),
):
    mensagem = {
        "mensagem": (
            "Se os dados informados estiverem cadastrados, "
            "um código será enviado por e-mail."
        )
    }

    usuario = (
        db.query(UsuarioModel).filter(UsuarioModel.email == str(dados.email)).first()
    )

    if not usuario or not usuario.ativo:
        return mensagem

    agora = datetime.now(timezone.utc).replace(tzinfo=None)

    ultima_solicitacao = (
        db.query(PasswordResetCodeModel)
        .filter(PasswordResetCodeModel.usuario_id == usuario.id)
        .order_by(PasswordResetCodeModel.created_at.desc())
        .first()
    )

    if ultima_solicitacao and ultima_solicitacao.created_at > agora - timedelta(
        seconds=60
    ):
        return mensagem

    # Invalida códigos anteriores ainda não utilizados.
    db.query(PasswordResetCodeModel).filter(
        PasswordResetCodeModel.usuario_id == usuario.id,
        PasswordResetCodeModel.used_at.is_(None),
    ).update(
        {"used_at": agora},
        synchronize_session=False,
    )

    codigo = gerar_codigo_recuperacao()

    novo_codigo = PasswordResetCodeModel(
        usuario_id=usuario.id,
        codigo_hash=gerar_hash_codigo_recuperacao(codigo),
        expires_at=agora + timedelta(minutes=10),
        tentativas=0,
    )

    try:
        db.add(novo_codigo)
        db.flush()

        # Envia o código pelo Gmail.
        enviar_codigo_recuperacao(usuario.email, codigo)

        db.commit()

    except EmailEnvioError:
        db.rollback()

    except Exception:
        db.rollback()
        raise

    return mensagem


@router.post(
    "/api/auth/recuperacao-senha/verificar",
    response_model=TokenRedefinicaoSenhaResponse,
)
def verificar_codigo_recuperacao_senha(
    dados: VerificarCodigoRecuperacaoRequest,
    db: Session = Depends(get_db),
):
    usuario = (
        db.query(UsuarioModel).filter(UsuarioModel.email == str(dados.email)).first()
    )

    mensagem_erro = "Código inválido ou expirado."

    if not usuario or not usuario.ativo:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    codigo_registro = (
        db.query(PasswordResetCodeModel)
        .filter(
            PasswordResetCodeModel.usuario_id == usuario.id,
            PasswordResetCodeModel.used_at.is_(None),
        )
        .order_by(PasswordResetCodeModel.id.desc())
        .first()
    )

    if not codigo_registro:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    agora = datetime.now(timezone.utc).replace(tzinfo=None)

    if codigo_registro.expires_at <= agora:
        codigo_registro.used_at = agora
        db.commit()

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    if codigo_registro.tentativas >= 5:
        codigo_registro.used_at = agora
        db.commit()

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    if not verificar_codigo_recuperacao(
        dados.codigo,
        codigo_registro.codigo_hash,
    ):
        codigo_registro.tentativas += 1

        if codigo_registro.tentativas >= 5:
            codigo_registro.used_at = agora

        db.commit()

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    codigo_registro.used_at = agora
    db.commit()

    reset_token = criar_token_acesso(
        data={
            "sub": "password_reset",
            "uid": usuario.id,
            "rid": codigo_registro.id,
            "purpose": "password_reset",
        },
        expires_delta=timedelta(minutes=10),
    )

    return {
        "reset_token": reset_token,
    }


@router.post(
    "/api/auth/recuperacao-senha/redefinir",
    response_model=MensagemRecuperacaoResponse,
)
def redefinir_senha(
    dados: RedefinirSenhaRequest,
    db: Session = Depends(get_db),
):
    mensagem_erro = "Token de redefinição inválido ou expirado."

    try:
        payload = jwt.decode(
            dados.reset_token,
            SECRET_KEY,
            algorithms=[ALGORITHM],
        )
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    if (
        payload.get("sub") != "password_reset"
        or payload.get("purpose") != "password_reset"
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    usuario_id = payload.get("uid")
    recuperacao_id = payload.get("rid")

    if not usuario_id or not recuperacao_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    usuario = (
        db.query(UsuarioModel)
        .filter(
            UsuarioModel.id == usuario_id,
            UsuarioModel.ativo.is_(True),
        )
        .first()
    )

    recuperacao = (
        db.query(PasswordResetCodeModel)
        .filter(
            PasswordResetCodeModel.id == recuperacao_id,
            PasswordResetCodeModel.usuario_id == usuario_id,
        )
        .first()
    )

    if not usuario or not recuperacao or recuperacao.used_at is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=mensagem_erro,
        )

    usuario.senha_hash = gerar_hash_senha(dados.nova_senha)

    # Remove o registro utilizado.
    # Assim, o mesmo reset_token não poderá ser reutilizado.
    db.delete(recuperacao)

    db.commit()

    return {"mensagem": "Senha redefinida com sucesso."}
