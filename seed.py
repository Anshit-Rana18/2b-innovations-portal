import argparse
from app.database import Base, SessionLocal, engine
from app.seed_data import SEED_USERS, seed_database


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed 2B Innovations internal portal database.")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Clear existing users/emails and re-seed fresh demo data.",
    )
    args = parser.parse_args()

    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        result = seed_database(db, force=args.reset)
        print(
            f"Seed complete: {result['users_created']} users created, "
            f"{result['emails_created']} emails created."
        )
        print("Demo accounts (password: Password@123):")
        for u in SEED_USERS:
            print(f"  - {u['full_name']} ({u['role']}): {u['internal_email']}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
