import argparse
from app.database import Base, SessionLocal, engine, ensure_schema_updates
from app.seed_data import get_seed_users, seed_database


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed 2B Innovations internal portal database.")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Clear existing users/emails/chats and re-seed fresh admin data.",
    )
    args = parser.parse_args()

    Base.metadata.create_all(bind=engine)
    ensure_schema_updates()
    db = SessionLocal()
    try:
        result = seed_database(db, force=args.reset)
        print(
            f"Seed complete: {result['users_created']} users created, "
            f"{result['emails_created']} emails created."
        )
        print("Initial Admin account (default password: Password@123):")
        for u in get_seed_users():
            print(f"  - {u['full_name']} ({u['role']}): {u['internal_email']}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
