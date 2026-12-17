#!/bin/sh
# Painel da bancada motor-gerador: serve web/ e abre o navegador.
# Uso:  ./painel.sh             abre o painel
#       ./painel.sh --upload    grava o firmware no Uno e abre o painel
# A porta serial precisa estar livre: feche pio device monitor e o monitor do VS Code.
cd "$(dirname "$0")" || exit 1
PORTA=8000

if [ "${1:-}" = "--upload" ]; then
  PIO=$(command -v pio || command -v platformio || echo "$HOME/.platformio/penv/bin/platformio")
  echo "== gravando o firmware com $PIO =="
  "$PIO" run -e uno -t upload || exit 1
fi

python3 -m http.server "$PORTA" --bind 127.0.0.1 --directory web &
SERVIDOR=$!
trap 'kill $SERVIDOR 2>/dev/null' EXIT
sleep 1
echo "== painel em http://127.0.0.1:$PORTA/ =="
( xdg-open "http://127.0.0.1:$PORTA/" >/dev/null 2>&1 ) || ( wslview "http://127.0.0.1:$PORTA/" >/dev/null 2>&1 ) || \
  echo "Se o navegador não abrir sozinho, acesse http://127.0.0.1:$PORTA/"
echo "Ctrl+C encerra o servidor (a página perde a conexão com o Uno)."
wait $SERVIDOR
