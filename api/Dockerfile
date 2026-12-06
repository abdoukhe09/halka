FROM golang:1.26.8-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/halka-api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/halka-api /halka-api
EXPOSE 8080
ENTRYPOINT ["/halka-api"]
