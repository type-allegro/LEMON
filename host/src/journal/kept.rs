//! Statements of the paths that every event takes: SQLite compiles each of them once per connection
//! (`schema::STATEMENTS`). Compiling takes longer than running for most of them, and a line of a
//! transcript runs about fifty.
use rusqlite::{Connection, Params, Result, Row};

pub(crate) trait Kept {
    /// `Connection::query_row` with a statement that is kept.
    fn row<T, P, F>(&self, sql: &str, params: P, read: F) -> Result<T>
    where
        P: Params,
        F: FnOnce(&Row<'_>) -> Result<T>;

    /// `Connection::execute` with a statement that is kept.
    fn run<P: Params>(&self, sql: &str, params: P) -> Result<usize>;
}

impl Kept for Connection {
    fn row<T, P, F>(&self, sql: &str, params: P, read: F) -> Result<T>
    where
        P: Params,
        F: FnOnce(&Row<'_>) -> Result<T>,
    {
        self.prepare_cached(sql)?.query_row(params, read)
    }

    fn run<P: Params>(&self, sql: &str, params: P) -> Result<usize> {
        self.prepare_cached(sql)?.execute(params)
    }
}
