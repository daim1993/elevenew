FROM node:22-alpine
WORKDIR /app
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev
COPY --chown=node:node . .
RUN chown node:node /app/server
ENV NODE_ENV=production PORT=4000
USER node
EXPOSE 4000
WORKDIR /app/server
HEALTHCHECK --interval=30s --timeout=4s CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1
CMD ["node", "server.js"]
