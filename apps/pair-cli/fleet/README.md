# Fleet hub

`docker-compose.yml` runs the Postgres 16 database of `pair-cli fleet server`. It listens on `127.0.0.1` and has no default password.

```bash
export FLEET_DB_PASSWORD='<your password>'
docker compose up -d --wait
PGPASSWORD="$FLEET_DB_PASSWORD" pair-cli fleet server --db postgres://fleet@127.0.0.1:5432/fleet
curl http://127.0.0.1:4790/health
```

TLS and reverse proxy, SSH tunnel, retention and backup are in the [Fleet hub guide](https://pair.foomakers.com/docs/guides/fleet-hub).

## Integration tests

The hub's integration tests need a real Postgres and are skipped without one. Each test file creates and drops its own database.

```bash
PAIR_FLEET_TEST_DB="postgres://fleet:$FLEET_DB_PASSWORD@127.0.0.1:5432/fleet" pnpm --filter @pair/pair-cli test:integration
```
