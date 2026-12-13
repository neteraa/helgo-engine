package cmdadmin

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/urfave/cli/v3"

	"github.com/gosom/google-maps-scraper/admin"
	adminpg "github.com/gosom/google-maps-scraper/admin/postgres"
	gocli "github.com/gosom/google-maps-scraper/cli"
	"github.com/gosom/google-maps-scraper/cryptoext"
	"github.com/gosom/google-maps-scraper/env"
	saas "github.com/gosom/google-maps-scraper/saas"
)

var Command = &cli.Command{
	Name:  "admin",
	Usage: "Admin tasks",
	Commands: []*cli.Command{
		{
			Name:  "bootstrap",
			Usage: "Create the initial admin user and API key from environment variables",
			Action: runBootstrap,
		},
		{
			Name:  "create-user",
			Usage: "Create or update a user",
			Flags: []cli.Flag{
				&cli.StringFlag{
					Name:     "username",
					Aliases:  []string{"u"},
					Usage:    "Username of the user",
					Value:    "admin",
					Required: false,
				},
				&cli.StringFlag{
					Name:    "password",
					Aliases: []string{"p"},
					Usage:   "Password (generated if not provided)",
				},
				&cli.StringFlag{
					Name:    "database-url",
					Usage:   "PostgreSQL connection string",
					Value:   saas.DefaultDatabaseURL,
					Sources: cli.EnvVars(saas.EnvDatabaseURL),
				},
				&cli.StringFlag{
					Name:     "encryption-key",
					Usage:    "Hex-encoded 32-byte encryption key for sensitive data",
					Sources:  cli.EnvVars(saas.EnvEncryptionKey),
					Value:    "0398d4cad290e145cb8242bb74e045264564d384d33ada80ff7702e460e6956c",
					Required: false,
				},
			},
			Action: runCreateUser,
		},
	},
}

func runBootstrap(ctx context.Context, _ *cli.Command) error {
	username := "admin"
	password := os.Getenv("HELGO_BOOTSTRAP_PASSWORD")
	rawKey := os.Getenv("HELGO_BOOTSTRAP_API_KEY")
	if password == "" || rawKey == "" {
		return fmt.Errorf("HELGO_BOOTSTRAP_PASSWORD and HELGO_BOOTSTRAP_API_KEY must be set")
	}
	if !strings.HasPrefix(rawKey, "gms_") || len(rawKey) < 40 {
		return fmt.Errorf("HELGO_BOOTSTRAP_API_KEY has an invalid format")
	}

	databaseURL := os.Getenv(saas.EnvDatabaseURL)
	if databaseURL == "" {
		return fmt.Errorf("%s is required", saas.EnvDatabaseURL)
	}
	encryptionKey, err := cryptoext.ParseEncryptionKey(os.Getenv(saas.EnvEncryptionKey))
	if err != nil {
		return err
	}
	store, err := adminpg.New(ctx, databaseURL, encryptionKey)
	if err != nil {
		return fmt.Errorf("failed to connect to database: %w", err)
	}

	existingUser, err := store.GetUser(ctx, username)
	if err != nil && err != admin.ErrUserNotFound {
		return fmt.Errorf("failed to check existing admin: %w", err)
	}
	if existingUser == nil {
		if _, err := store.CreateUser(ctx, username, password); err != nil {
			return fmt.Errorf("failed to create admin user: %w", err)
		}
	} else if err := store.UpdatePassword(ctx, username, password); err != nil {
		return fmt.Errorf("failed to rotate admin password: %w", err)
	}

	user, err := store.GetUser(ctx, username)
	if err != nil {
		return fmt.Errorf("failed to retrieve admin user: %w", err)
	}
	_, err = store.CreateAPIKey(ctx, user.ID, "Helgo Prospector", cryptoext.Sha256Hash(rawKey), rawKey[:12])
	if err != nil {
		return fmt.Errorf("failed to create Helgo Prospector API key: %w", err)
	}
	fmt.Printf("Bootstrap completed: admin user ready; API key created (prefix %s). Secrets were not printed.\\n", rawKey[:12])
	return nil
}

func runCreateUser(ctx context.Context, cmd *cli.Command) error {
	gocli.PrintBanner("Google Maps Scraper Pro - Admin User Management")

	username := cmd.String("username")
	password := cmd.String("password")
	databaseURL := cmd.String("database-url")

	env.LogUnsetEnvs(saas.EnvDatabaseURL, saas.EnvEncryptionKey)

	encryptionKey, err := cryptoext.ParseEncryptionKey(cmd.String("encryption-key"))
	if err != nil {
		return err
	}

	store, err := adminpg.New(ctx, databaseURL, encryptionKey)
	if err != nil {
		return fmt.Errorf("failed to connect to database: %w", err)
	}

	fmt.Printf("Creating/updating user '%s'...\n", username)

	// Generate password if not provided
	if password == "" {
		password = cryptoext.GenerateRandomHex(16)
	}

	// Check if user exists
	existingUser, err := store.GetUser(ctx, username)
	if err != nil && err != admin.ErrUserNotFound {
		return fmt.Errorf("failed to check existing user: %w", err)
	}

	var userCreated bool

	if existingUser != nil {
		if err := store.UpdatePassword(ctx, username, password); err != nil {
			return fmt.Errorf("failed to update password: %w", err)
		}

		fmt.Println("Password updated for existing user")
	} else {
		_, err := store.CreateUser(ctx, username, password)
		if err != nil {
			return fmt.Errorf("failed to create user: %w", err)
		}

		userCreated = true

		fmt.Println("New user created")
	}

	gocli.PrintCredentials(username, password, "", userCreated)

	return nil
}
