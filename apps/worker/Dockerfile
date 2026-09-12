# Worker de sincronização — deploy no Railway / Fly.io / qualquer host de container
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/db/package.json packages/db/
COPY apps/worker/package.json apps/worker/
RUN npm ci --workspace=@amz/db --workspace=@amz/worker --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/db packages/db
COPY apps/worker apps/worker
RUN npm run build -w packages/db && npm run build -w apps/worker

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production TZ=America/Sao_Paulo
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/db/package.json ./packages/db/
COPY --from=build /app/packages/db/dist ./packages/db/dist
COPY --from=build /app/apps/worker/package.json ./apps/worker/
COPY --from=build /app/apps/worker/dist ./apps/worker/dist
EXPOSE 8080
CMD ["node", "apps/worker/dist/index.js"]
