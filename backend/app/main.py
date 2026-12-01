"""Inicialização da API REAB e registro das rotas."""

import os
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from slowapi.middleware import SlowAPIMiddleware
from app.core.database import ENV_PATH
from app.core.rate_limit import limiter, login_storage
from app.routers.auth import router as auth_router
from app.routers.usuarios import router as usuarios_router
from app.routers.pacientes import router as pacientes_router
from app.routers.consultas import router as consultas_router
from app.routers.dashboard import router as dashboard_router
from app.routers.agendamentos import router as agendamentos_router
from app.routers.avaliacoes import router as avaliacoes_router

app = FastAPI(title="Prontuário Eletrônico API", version="1.0.0")
app.state.limiter = limiter
app.add_middleware(SlowAPIMiddleware)

load_dotenv(ENV_PATH)
CORS_ORIGINS = [
    origem.strip()
    for origem in os.getenv(
        "CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
    ).split(",")
    if origem.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def home():
    return {"mensagem": "API de Prontuário Eletrônico rodando com sucesso!"}


app.include_router(auth_router)
app.include_router(usuarios_router)
app.include_router(pacientes_router)
app.include_router(consultas_router)
app.include_router(dashboard_router)
app.include_router(agendamentos_router)
app.include_router(avaliacoes_router)
