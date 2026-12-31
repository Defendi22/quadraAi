FROM python:3.14-slim AS build
COPY --from=ghcr.io/astral-sh/uv:latest /uv /bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY apps/api/pyproject.toml apps/api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY apps/api/src ./src
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.14-slim
# O pip não é usado em execução e traz dependências antigas embutidas.
RUN useradd --system --uid 10001 quadraai && pip uninstall --yes --quiet --root-user-action ignore pip
WORKDIR /app
COPY --from=build /app/.venv /app/.venv
COPY apps/api/alembic.ini ./
COPY apps/api/migrations ./migrations
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
USER quadraai
EXPOSE 8000
CMD ["uvicorn", "--factory", "quadraai.main:create_app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--no-access-log", "--no-server-header"]
