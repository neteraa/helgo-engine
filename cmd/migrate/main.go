package main

import (
	"fmt"
	"os"

	"github.com/gosom/google-maps-scraper/migrations"
)

func main() {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		fmt.Fprintln(os.Stderr, "DATABASE_URL is required")
		os.Exit(1)
	}

	n, err := migrations.RunWithDSN(dsn)
	if err != nil {
		fmt.Fprintf(os.Stderr, "database migrations failed: %v\n", err)
		os.Exit(1)
	}

	fmt.Printf("Database migrations complete; applied %d migration(s)\n", n)
}
