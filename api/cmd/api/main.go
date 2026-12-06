package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"halka/api/internal/httpapi"
	"halka/api/internal/store"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	databaseURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	jwtSecret := os.Getenv("JWT_SECRET")
	if databaseURL == "" || len(jwtSecret) < 32 {
		logger.Error("DATABASE_URL is required and JWT_SECRET must be at least 32 characters")
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		logger.Error("create database pool", "error", err)
		os.Exit(1)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		logger.Error("connect to database", "error", err)
		os.Exit(1)
	}
	if err := store.Migrate(ctx, pool); err != nil {
		logger.Error("apply database migrations", "error", err)
		os.Exit(1)
	}

	address := httpAddress()
	handler, err := httpapi.New(pool, []byte(jwtSecret), logger, httpapi.LiveKitConfig{
		APIURL:    strings.TrimSpace(os.Getenv("LIVEKIT_API_URL")),
		WSURL:     strings.TrimSpace(os.Getenv("LIVEKIT_WS_URL")),
		APIKey:    strings.TrimSpace(os.Getenv("LIVEKIT_API_KEY")),
		APISecret: strings.TrimSpace(os.Getenv("LIVEKIT_API_SECRET")),
	})
	if err != nil {
		logger.Error("configure LiveKit", "error", err)
		os.Exit(1)
	}
	server := &http.Server{
		Addr:              address,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	runCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-runCtx.Done()
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer shutdownCancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			logger.Error("shutdown HTTP server", "error", err)
		}
	}()

	logger.Info("starting Halka API", "address", address)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("HTTP server stopped", "error", err)
		os.Exit(1)
	}
}

func httpAddress() string {
	address := strings.TrimSpace(os.Getenv("PORT"))
	if address == "" {
		address = strings.TrimSpace(os.Getenv("HTTP_ADDR"))
	}
	if address == "" {
		return ":8080"
	}
	if !strings.Contains(address, ":") {
		return ":" + address
	}
	return address
}
