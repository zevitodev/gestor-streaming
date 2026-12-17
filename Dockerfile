FROM node:22-slim
WORKDIR /app
COPY src ./src
COPY public ./public
ENV NODE_NO_WARNINGS=1
EXPOSE 3000
# Se o painel parar de responder, o Docker marca o contêiner como "unhealthy" (veja com: docker compose ps)
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORTA||3000)+'/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
