import pytest
from pydantic import ValidationError

from app.schemas.user import UsuarioCreate, ResponsavelCadastro
from app.schemas.password_reset import RedefinirSenhaRequest


@pytest.mark.parametrize(
    "senha",
    [
        "A" * 80,
        "🔒" * 19,  # 19 emojis = 76 bytes
    ],
)
def test_usuario_create_rejeita_senha_maior_que_72_bytes(senha):
    with pytest.raises(ValidationError, match="72 bytes"):
        UsuarioCreate(
            nome="Fisioterapeuta Teste",
            email="fisio@example.com",
            whatsapp="5575999999999",
            senha=senha,
        )


@pytest.mark.parametrize("senha", ["A" * 80, "🔒" * 19])
def test_responsavel_rejeita_senha_maior_que_72_bytes(senha):
    with pytest.raises(ValidationError, match="72 bytes"):
        ResponsavelCadastro(
            nome="Responsavel Teste",
            email="responsavel@example.com",
            whatsapp="5575999999999",
            senha=senha,
        )


@pytest.mark.parametrize("senha", ["A" * 80, "🔒" * 19])
def test_redefinicao_rejeita_senha_maior_que_72_bytes(senha):
    with pytest.raises(ValidationError, match="72 bytes"):
        RedefinirSenhaRequest(
            reset_token="token-ficticio-com-tamanho-suficiente",
            nova_senha=senha,
        )
