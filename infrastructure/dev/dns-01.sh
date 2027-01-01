#!/bin/sh
# Provedor de DNS do ambiente local. O lego chama: present|cleanup <nome> <valor>
case $1 in
present) path=set-txt body="{\"host\":\"$2\",\"value\":\"$3\"}" ;;
cleanup) path=clear-txt body="{\"host\":\"$2\"}" ;;
*) exit 0 ;;
esac
wget -qO- --post-data "$body" "http://dns:8055/$path"
