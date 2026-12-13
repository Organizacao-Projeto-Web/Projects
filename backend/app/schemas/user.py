from datetime import datetime
from typing import Literal, Optional

from pydantic import field_validator
from app.core.security import validar_tamanho_senha

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.schemas.clinic import ClinicaResponse


class UsuarioBase(BaseModel):
    nome: str = Field(min_length=2, max_length=150)
    email: EmailStr

    whatsapp: Optional[str] = Field(
        default=None,
        min_length=10,
        max_length=20,
    )

    crefito: Optional[str] = Field(
        default=None,
        min_length=3,
        max_length=30,
    )

    cargo: Literal[
        "fisioterapeuta",
        "admin",
        "recepcao",
    ] = "fisioterapeuta"


class UsuarioCreate(UsuarioBase):
    model_config = ConfigDict(extra="forbid")

    whatsapp: str = Field(
        min_length=10,
        max_length=20,
    )

    senha: str = Field(
        min_length=8,
        max_length=128,
    )

    @field_validator("senha")
    @classmethod
    def validar_senha(cls, valor: str) -> str:
        return validar_tamanho_senha(valor)


class UsuarioUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nome: Optional[str] = Field(default=None, min_length=2, max_length=150)
    email: Optional[EmailStr] = None
    whatsapp: Optional[str] = Field(default=None, min_length=10, max_length=20)
    crefito: Optional[str] = Field(default=None, min_length=3, max_length=30)
    cargo: Optional[Literal["fisioterapeuta", "recepcao"]] = None
    ativo: Optional[bool] = None


class UsuarioResponse(UsuarioBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    clinica_id: int
    ativo: bool
    created_at: datetime


class Token(BaseModel):
    access_token: str
    token_type: str


class TokenData(BaseModel):
    email: Optional[str] = None


class ClinicaCadastro(BaseModel):
    nome: str = Field(min_length=2, max_length=150)
    cnpj: str = Field(pattern=r"^\d{14}$")


class ResponsavelCadastro(BaseModel):
    nome: str = Field(min_length=2, max_length=150)
    email: EmailStr

    whatsapp: str = Field(
        min_length=10,
        max_length=20,
    )

    senha: str = Field(min_length=8, max_length=128)

    @field_validator("senha")
    @classmethod
    def validar_senha(cls, valor: str) -> str:
        return validar_tamanho_senha(valor)

    crefito: Optional[str] = Field(
        default=None,
        min_length=3,
        max_length=30,
    )


class PrimeiroCadastro(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clinica: ClinicaCadastro
    responsavel: ResponsavelCadastro


class PrimeiroCadastroResponse(BaseModel):
    clinica: ClinicaResponse
    responsavel: UsuarioResponse
