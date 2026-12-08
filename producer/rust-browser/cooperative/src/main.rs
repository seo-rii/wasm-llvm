use std::convert::Infallible;
use wasm_encoder::{
    reencode::{self, Error, Reencode},
    *,
};
use wasmparser as wp;
type EncodeResult<T> = Result<T, Error<Infallible>>;
#[derive(Default)]
struct CooperativeCompiler {
    imported_functions: u32,
    types: u32,
    calls: [usize; 3],
}
impl Reencode for CooperativeCompiler {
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
        Ok(())
    }
    fn parse_import_section(
        &mut self,
        out: &mut ImportSection,
        section: wp::ImportSectionReader,
    ) -> EncodeResult<()> {
        for i in section.clone().into_imports() {
            if matches!(i?.ty, wp::TypeRef::Func(_)) {
                self.imported_functions += 1;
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
        Ok(())
    }
    // The scheduler imports precede the original defined functions in the index space.
    fn function_index(&mut self, f: u32) -> EncodeResult<u32> {
        Ok(if f < self.imported_functions {
            f
        } else {
            f + 3
        })
    }
    fn parse_function_body(
        &mut self,
        out: &mut CodeSection,
        body: wp::FunctionBody,
    ) -> EncodeResult<()> {
        let mut f = self.new_function_with_parsed_locals(&body)?;
        let mut reader = body.get_operators_reader()?;
        while !reader.eof() {
            let op = reader.read()?;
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
    assert_eq!(
        args.len(),
        3,
        "usage: qualify-private-rustc INPUT.wasm OUTPUT.wasm"
    );
    let input = std::fs::read(&args[1]).unwrap();
    let mut transform = CooperativeCompiler::default();
    let mut module = Module::new();
    transform
        .parse_core_module(&mut module, wp::Parser::new(0), &input)
        .unwrap();
    std::fs::write(&args[2], module.finish()).unwrap();
    println!(
        "Replaced wait32/wait64/notify instructions: {:?}",
        transform.calls
    );
}
