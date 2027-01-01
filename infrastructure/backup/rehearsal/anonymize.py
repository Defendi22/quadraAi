"""Anonimiza um cliente com o código da API, para comparar com o que a restauração refaz."""

import sys
from uuid import UUID

from quadraai.core.db import transaction
from quadraai.core.scope import Scope
from quadraai.modules.customers import service

tenant, customer = UUID(sys.argv[1]), UUID(sys.argv[2])
with transaction("api", tenant_id=tenant) as db:
    scope = Scope(db, tenant, None)
    service.anonymize_customer(scope, customer, service.get_customer(scope, customer).version)
