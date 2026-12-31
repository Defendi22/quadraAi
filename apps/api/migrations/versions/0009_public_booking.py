"""Link seguro da reserva feita pela página (PLAN.md, seção 11.1)."""

from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # O hash encontra a reserva. A cópia cifrada permite mandar o mesmo link de novo, em uma
    # repetição do envio e, mais à frente, nos e-mails. Quem copiar só o banco não abre nenhum.
    op.execute(
        "ALTER TABLE reservations ADD COLUMN access_token_encrypted text,"
        " ADD CHECK ((access_token_hash IS NULL) = (access_token_encrypted IS NULL))"
    )


def downgrade() -> None:
    raise NotImplementedError("Correções são feitas com uma nova migration.")
