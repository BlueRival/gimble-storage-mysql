#!/bin/sh
# Starts MySQL in containers, one after another, and runs the live tests on each. What processes do at the same time
# can only be tested on a real database.
set -eu
for version in 8.4 9.7; do
  container="$(docker run --detach --rm --env MYSQL_ROOT_PASSWORD=gimble --env MYSQL_DATABASE=gimble --publish 127.0.0.1::3306 "mysql:$version")"
  trap 'docker stop "$container" >/dev/null' EXIT
  # A new container starts the server twice. The first one, which makes the database, takes no connection by network.
  until docker exec "$container" mysql --host=127.0.0.1 --user=root --password=gimble --execute='SELECT 1' gimble >/dev/null 2>&1; do sleep 1; done
  # The container makes its own certificate, so the test does not check it.
  GIMBLE_MYSQL_URL="mysql://root:gimble@$(docker port "$container" 3306)/gimble?ssl=%7B%22rejectUnauthorized%22%3Afalse%7D" npm run test:live
  docker stop "$container" >/dev/null
  trap - EXIT
done
