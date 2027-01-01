use crate::{Result, Role};
use wasmi::{
    Config, Engine, Linker, Memory, Module, Store, StoreLimits, StoreLimitsBuilder, TypedFunc,
};

pub struct Guest {
    store: Store<StoreLimits>,
    memory: Memory,
    entry: TypedFunc<(i32, i32, i32, i64, f32), i32>,
}
impl Guest {
    pub fn load(wasm: &[u8], role: Role) -> Result<Self> {
        let mut config = Config::default();
        config.consume_fuel(true).wasm_multi_memory(false);
        let engine = Engine::new(&config);
        let module = Module::new(&engine, wasm).map_err(|_| "wasm-validation")?;
        if module.imports().len() != 0 {
            return Err("guest-import");
        }
        let limits = StoreLimitsBuilder::new()
            .memory_size(2 * 1024 * 1024)
            .instances(1)
            .memories(1)
            .tables(1)
            .table_elements(1024)
            .trap_on_grow_failure(true)
            .build();
        let mut store = Store::new(&engine, limits);
        store.limiter(|limits| limits);
        store.set_fuel(300_000).map_err(|_| "budget")?;
        let instance = Linker::new(&engine)
            .instantiate_and_start(&mut store, &module)
            .map_err(|_| "guest-start")?;
        let memory = instance
            .get_memory(&store, "memory")
            .ok_or("guest-memory")?;
        if memory.data_size(&store) < 65536 {
            return Err("guest-memory");
        }
        let entry = instance
            .get_typed_func::<(i32, i32, i32, i64, f32), i32>(&store, "nano")
            .map_err(|_| "guest-entry")?;
        let kind = entry
            .call(&mut store, (0, 0, 0, 0, 0.))
            .map_err(|_| "guest-role")?;
        if kind
            != match role {
                Role::Processor => 1,
                Role::Backend => 2,
            }
        {
            return Err("guest-role");
        }
        Ok(Self {
            store,
            memory,
            entry,
        })
    }

    pub fn execute(
        &mut self,
        op: i32,
        count: i32,
        rate: i32,
        pos: i64,
        value: f32,
        input: &[u8],
        output: &mut [u8],
    ) -> Result<()> {
        self.store
            .set_fuel(100_000 + count as u64 * 600)
            .map_err(|_| "budget")?;
        self.memory
            .write(&mut self.store, 0, input)
            .map_err(|_| "guest-input")?;
        // A missing output write must not replay samples from the previous block.
        self.memory.data_mut(&mut self.store)[32768..32768 + output.len()].fill(0xff);
        let written = self
            .entry
            .call(&mut self.store, (op, count, rate, pos, value))
            .map_err(|_| "guest-trap")?;
        if written != count {
            return Err("wrong-count");
        }
        self.memory
            .read(&self.store, 32768, output)
            .map_err(|_| "guest-output")
    }
}
