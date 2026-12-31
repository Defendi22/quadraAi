"""As migrations rodam com app_owner, o único papel dono das tabelas."""

import os

from alembic import context
from sqlalchemy import create_engine

url = os.environ["QUADRAAI_OWNER_DATABASE_URL"]
engine = create_engine(url)
with engine.connect() as connection:
    context.configure(connection=connection, target_metadata=None, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()
engine.dispose()
