# Whether the server and the database answer, a line each half second.
# <project> <out>
while sleep 0.4; do
  api=down db=down
  [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 http://127.0.0.1:3000/readyz)" != 200 ] || api=up
  id="$(docker ps -q --filter "label=com.docker.compose.project=$1" --filter label=com.docker.compose.service=postgres | head -1)"
  [ -z "$id" ] || ! timeout 2 docker exec "$id" sh -c 'pg_isready -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' 2>/dev/null || db=up
  echo "$(date +%s.%N) $api $db" >>"$2"
done
