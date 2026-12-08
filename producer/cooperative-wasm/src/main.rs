use std::convert::Infallible;
use wasm_encoder::{
    reencode::{self, Error, Reencode},
    *,
};
use wasmparser as wp;
type EncodeResult<T> = Result<T, Error<Infallible>>;
#[derive(Default)]
struct CooperativeModule {
    imported_functions: u32,
    types: u32,
    calls: [usize; 3],
    yield_function: Option<u32>,
    defined_function: u32,
    imported_globals: u32,
    yield_counter: Option<u32>,
    yield_sites: u32,
}
impl Reencode for CooperativeModule {
    type Error = Infallible;
    fn memory_type(&mut self, m: wp::MemoryType) -> EncodeResult<MemoryType> {
        // All helper instances use the same ordinary Memory in one Worker.
        let mut ty = reencode::utils::memory_type(self, m);
        ty.shared = false;
        Ok(ty)
    }
    fn parse_type_section(
        &mut self,
        out: &mut TypeSection,
        section: wp::TypeSectionReader,
    ) -> EncodeResult<()> {
        reencode::utils::parse_type_section(self, out, section)?;
        self.types = out.len();
        use ValType::*;
        out.ty().function([I32, I32, I64, I32], [I32]);
        out.ty().function([I32, I64, I64, I32], [I32]);
        out.ty().function([I32, I32, I32], [I32]);
        if self.yield_function.is_some() {
            out.ty().function([], []);
        }
        Ok(())
    }
    fn parse_global_section(
        &mut self,
        out: &mut GlobalSection,
        section: wp::GlobalSectionReader,
    ) -> EncodeResult<()> {
        reencode::utils::parse_global_section(self, out, section)?;
        if self.yield_function.is_some() {
            self.yield_counter = Some(self.imported_globals + out.len());
            out.global(
                GlobalType {
                    val_type: ValType::I32,
                    mutable: true,
                    shared: false,
                },
                &ConstExpr::i32_const(0),
            );
        }
        Ok(())
    }
    fn parse_import_section(
        &mut self,
        out: &mut ImportSection,
        section: wp::ImportSectionReader,
    ) -> EncodeResult<()> {
        for i in section.clone().into_imports() {
            match i?.ty {
                wp::TypeRef::Func(_) => self.imported_functions += 1,
                wp::TypeRef::Global(_) => self.imported_globals += 1,
                _ => {}
            }
        }
        reencode::utils::parse_import_section(self, out, section)?;
        for (i, name) in ["wait32", "wait64", "notify"].into_iter().enumerate() {
            out.import(
                "cooperative",
                name,
                EntityType::Function(self.types + i as u32),
            );
        }
        if self.yield_function.is_some() {
            out.import("cooperative", "yield", EntityType::Function(self.types + 3));
        }
        Ok(())
    }
    // The scheduler imports precede the original defined functions in the index space.
    fn function_index(&mut self, f: u32) -> EncodeResult<u32> {
        Ok(if f < self.imported_functions {
            f
        } else {
            f + 3 + u32::from(self.yield_function.is_some())
        })
    }
    fn parse_function_body(
        &mut self,
        out: &mut CodeSection,
        body: wp::FunctionBody,
    ) -> EncodeResult<()> {
        let yielding = self.yield_function == Some(self.defined_function);
        self.defined_function += 1;
        let mut f = self.new_function_with_parsed_locals(&body)?;
        let mut reader = body.get_operators_reader()?;
        while !reader.eof() {
            let op = reader.read()?;
            if yielding && matches!(op, wp::Operator::Loop { .. }) {
                f.instruction(&self.instruction(op)?);
                // Yield once per 4096 interpreter loop entries. Keep the common path inside Wasm.
                let counter = self
                    .yield_counter
                    .expect("yield instrumentation needs a global section");
                f.instruction(&Instruction::GlobalGet(counter));
                f.instruction(&Instruction::I32Const(1));
                f.instruction(&Instruction::I32Add);
                f.instruction(&Instruction::GlobalSet(counter));
                f.instruction(&Instruction::GlobalGet(counter));
                f.instruction(&Instruction::I32Const(4095));
                f.instruction(&Instruction::I32And);
                f.instruction(&Instruction::I32Eqz);
                f.instruction(&Instruction::If(BlockType::Empty));
                f.instruction(&Instruction::Call(self.imported_functions + 3));
                f.instruction(&Instruction::End);
                self.yield_sites += 1;
                continue;
            }
            let (i, mem) = match op {
                wp::Operator::MemoryAtomicWait32 { memarg } => (0, memarg),
                wp::Operator::MemoryAtomicWait64 { memarg } => (1, memarg),
                wp::Operator::MemoryAtomicNotify { memarg } => (2, memarg),
                _ => {
                    f.instruction(&self.instruction(op)?);
                    continue;
                }
            };
            assert_eq!(mem.memory, 0);
            self.calls[i] += 1;
            // Preserve the instruction offset. The host also checks alignment and bounds.
            f.instruction(&Instruction::I32Const(
                u32::try_from(mem.offset).unwrap() as i32
            ));
            f.instruction(&Instruction::Call(self.imported_functions + i as u32));
        }
        out.function(&f);
        Ok(())
    }
}
fn main() {
    let args: Vec<_> = std::env::args().collect();
    let yield_function = match &args[..] {
        [_, _, _] => None,
        [_, _, _, option, number] if option == "--yield-function" => Some(number.parse().expect("invalid defined function number")),
        _ => panic!("usage: wasm-private-atomics INPUT.wasm OUTPUT.wasm [--yield-function DEFINED-FUNCTION-ORDINAL]"),
    };
    let input = std::fs::read(&args[1]).unwrap();
    let mut transform = CooperativeModule {
        yield_function,
        ..Default::default()
    };
    let mut module = Module::new();
    transform
        .parse_core_module(&mut module, wp::Parser::new(0), &input)
        .unwrap();
    if yield_function.is_some() {
        assert!(transform.yield_sites > 0, "selected function had no loops");
    }
    std::fs::write(&args[2], module.finish()).unwrap();
    println!(
        "Replaced wait32/wait64/notify instructions: {:?}",
        transform.calls
    );
}
