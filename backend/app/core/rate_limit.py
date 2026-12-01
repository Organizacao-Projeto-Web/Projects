"""Estado compartilhado dos limites de acesso (por IP e por conta)."""

from slowapi import Limiter
from slowapi.util import get_remote_address
from limits import parse
from limits.storage import MemoryStorage
from limits.strategies import MovingWindowRateLimiter

limiter = Limiter(key_func=get_remote_address)
login_storage = MemoryStorage()
login_strategy = MovingWindowRateLimiter(login_storage)
LIMITE_LOGIN_CONTA = parse("5/15minute")
