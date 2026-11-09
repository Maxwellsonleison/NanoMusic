use super::{limits, protocol::*, Fault, WORKER_ARG};
use rquickjs::{Context, Ctx, Exception, Function, Object, Runtime, Value};
use std::{
    cell::RefCell,
    collections::VecDeque,
    io::{self, Read, Write},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

// The host still compiles the installed bundle via the embedding API.
// Network data cannot be passed to a JS compiler inside the context.
const LOCKDOWN: &str = r#"
(() => {
    const lock = (object, name) => Object.defineProperty(object, name, {
        value: undefined, writable: false, configurable: false
    });
    for (const sample of [() => {}, async () => {}, function* () {}, async function* () {}]) {
        lock(Object.getPrototypeOf(sample), "constructor");
    }
    lock(globalThis, "eval");
    lock(globalThis, "Function");
})();
"#;

pub fn run_from_args() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(WORKER_ARG.as_ref()) {
        return None;
    }
    if args.next().is_some() {
        return Some(2);
    }
    let status = run(&mut io::stdin().lock(), &mut io::stdout().lock());
    Some(if status.is_ok() { 0 } else { 2 })
}

fn run(input: &mut impl Read, output: &mut impl Write) -> Result<(), Fault> {
    let request: Request = decode_control(&read_frame(input, limits().control_bytes)?)?;
    if request.identity.protocol != PROTOCOL
        || request.host_api_minor > crate::extensions::plugin::HOST_API_MINOR
        || !request.sources.allows(request.operation)
    {
        return Err(Fault::Protocol);
    }
    let script = read_frame(input, limits().script_bytes)?;
    let arguments = read_frame(input, limits().content_bytes)?;
    let identity = request.identity.clone();
    let result = evaluate(&request, script, arguments, input, output);
    match result {
        Ok(bytes) => {
            write_frame(
                output,
                &encode_control(&Reply::Result {
                    identity,
                    bytes: bytes.len(),
                })?,
            )?;
            write_frame(output, &bytes)
        }
        Err(fault) => write_frame(output, &encode_control(&Reply::Failed { identity, fault })?),
    }
}

struct Budget {
    cutoff: Instant,
    remaining: Duration,
    slice: Instant,
    interrupted: bool,
}

fn evaluate(
    request: &Request,
    script: Vec<u8>,
    arguments: Vec<u8>,
    stdin: &mut impl Read,
    stdout: &mut impl Write,
) -> Result<Vec<u8>, Fault> {
    let runtime = Runtime::new().map_err(|_| Fault::Execution)?;
    runtime.set_memory_limit(limits().heap_bytes);
    runtime.set_max_stack_size(limits().stack_bytes);
    let now = Instant::now();
    let budget = Arc::new(Mutex::new(Budget {
        cutoff: now + Duration::from_millis(request.budget_ms.min(limits().call_ms)),
        remaining: Duration::from_millis(limits().script_budget_ms),
        slice: now,
        interrupted: false,
    }));
    runtime.set_interrupt_handler(Some(Box::new({
        let budget = budget.clone();
        move || {
            let mut guard = budget.lock().expect("worker budget");
            let now = Instant::now();
            guard.interrupted |= now >= guard.slice || now >= guard.cutoff;
            guard.interrupted
        }
    })));
    let context = Context::full(&runtime).map_err(|_| Fault::Execution)?;
    context.with(|ctx| {
        step(&budget, || ctx.eval::<(), _>(LOCKDOWN))?;
        let freeze: Function = step(&budget, || ctx.eval("Object.freeze"))?;
        let type_error_prototype: Object = step(&budget, || ctx.eval("TypeError.prototype"))?;
        let settings: Object = step(&budget, || ctx.json_parse(request.settings.to_string()))?
            .into_object()
            .ok_or(Fault::Protocol)?;
        step(&budget, || freeze.call::<_, ()>((settings.clone(),)))?;
        let config = Object::new(ctx.clone()).map_err(|_| Fault::Execution)?;
        config
            .set("protocol", PROTOCOL)
            .map_err(|_| Fault::Execution)?;
        config
            .set("settings", settings.clone())
            .map_err(|_| Fault::Execution)?;
        step(&budget, || freeze.call::<_, ()>((config.clone(),)))?;
        let services = Object::new(ctx.clone()).map_err(|_| Fault::Execution)?;
        services
            .set("settings", settings)
            .map_err(|_| Fault::Execution)?;
        let queue = std::rc::Rc::new(RefCell::new(VecDeque::new()));
        if request.network {
            let network = Object::new(ctx.clone()).map_err(|_| Fault::Execution)?;
            for (name, operation) in [
                ("get", NetworkOperation::Get),
                ("redirect", NetworkOperation::Redirect),
            ] {
                if !operation.allowed(request.host_api_minor) {
                    continue;
                }
                let handler = network_function(&ctx, std::rc::Rc::downgrade(&queue), operation)
                    .map_err(|_| Fault::Execution)?;
                network.set(name, handler).map_err(|_| Fault::Execution)?;
            }
            step(&budget, || freeze.call::<_, ()>((network.clone(),)))?;
            services
                .set("network", network)
                .map_err(|_| Fault::Execution)?;
        }
        step(&budget, || freeze.call::<_, ()>((services.clone(),)))?;
        let mut script_input = b"\"use strict\";\n".to_vec();
        script_input.extend(script);
        let handlers: Object = step(&budget, || ctx.eval(script_input))?;
        for name in [
            request.sources.lyrics.then_some("lyrics.search"),
            request.sources.lyrics.then_some("lyrics.fetch"),
            request.sources.audio.then_some("download.resolve"),
            request.sources.audio.then_some("download.prepare"),
            request.sources.audio.then_some("download.refresh"),
        ]
        .into_iter()
        .flatten()
        {
            let _: Function = step(&budget, || handlers.get(name))?;
        }
        let activate: Function = step(&budget, || handlers.get("activate"))?;
        let accepted = step(&budget, || activate.call((config,)))?;
        let accepted = finish(&ctx, &budget, accepted, || Ok(false))?;
        if accepted.as_bool() != Some(true) {
            return Err(Fault::Execution);
        }
        write_frame(
            stdout,
            &encode_control(&Reply::Ready {
                identity: request.identity.clone(),
            })?,
        )?;
        let bytes = if let Some(name) = request.operation.handler() {
            let function: Function = step(&budget, || handlers.get(name))?;
            let input = step(&budget, || ctx.json_parse(arguments))?;
            let mut index = 0;
            let value = step(&budget, || function.call((input, services))).map_err(|fault| {
                if fault == Fault::Execution {
                    handler_fault(&ctx)
                } else {
                    fault
                }
            })?;
            let value = finish(&ctx, &budget, value, || {
                let Some(pending) = queue.borrow_mut().pop_front() else {
                    return Ok(false);
                };
                if index >= limits().network_requests {
                    return Err(Fault::ResourceLimit);
                }
                let body = network_exchange(
                    request,
                    stdin,
                    stdout,
                    index,
                    pending.operation,
                    pending.url,
                )?;
                index += 1;
                match body {
                    Ok(text) => step(&budget, || pending.resolve.call::<_, ()>((text,)))?,
                    Err(fault) => step(&budget, || {
                        pending.reject.call::<_, ()>((business_code(fault),))
                    })?,
                }
                Ok(true)
            })?;
            let serialized = match step(&budget, || ctx.json_stringify(value)) {
                Err(Fault::Execution) => {
                    let error = ctx.catch();
                    // Cycles and unsupported JS types produce a TypeError.
                    // Other exceptions include execution in getters, stack and
                    // heap failures, which follow the source retry path.
                    let invalid_format = step(&budget, || {
                        Ok(error.is_error()
                            && error.as_object().and_then(Object::get_prototype).as_ref()
                                == Some(&type_error_prototype))
                    })?;
                    return Err(if invalid_format {
                        Fault::InvalidResult
                    } else {
                        Fault::Execution
                    });
                }
                result => result?,
            }
            .ok_or(Fault::InvalidResult)?;
            let data = step(&budget, || serialized.to_cstring())?;
            check_len(data.len(), request.operation.result_limit())?;
            data.as_str().as_bytes().to_vec()
        } else {
            b"null".to_vec()
        };
        // Process ownership is the cleanup boundary. A callback cannot hold it open.
        let _ = step(&budget, || {
            handlers.get::<_, Option<Function>>("deactivate")
        })
        .and_then(|function| match function {
            Some(function) => {
                step(&budget, || function.call::<_, Value>(("complete",))).map(|_| ())
            }
            None => Ok(()),
        });
        Ok(bytes)
    })
}

fn step<T>(
    budget: &Mutex<Budget>,
    action: impl FnOnce() -> rquickjs::Result<T>,
) -> Result<T, Fault> {
    let now = Instant::now();
    {
        let mut guard = budget.lock().expect("worker budget");
        if guard.interrupted || guard.remaining.is_zero() || now >= guard.cutoff {
            return Err(Fault::Timeout);
        }
        guard.slice = now
            + guard
                .remaining
                .min(Duration::from_millis(limits().slice_ms));
    }
    let result = action();
    let elapsed = now.elapsed();
    let mut guard = budget.lock().expect("worker budget");
    guard.remaining = guard.remaining.saturating_sub(elapsed);
    if guard.interrupted
        || Instant::now() >= guard.cutoff
        || elapsed >= Duration::from_millis(limits().slice_ms)
        || guard.remaining.is_zero()
    {
        return Err(Fault::Timeout);
    }
    result.map_err(|_| Fault::Execution)
}

struct PendingRequest<'js> {
    operation: NetworkOperation,
    url: String,
    resolve: Function<'js>,
    reject: Function<'js>,
}

fn network_function<'js>(
    ctx: &Ctx<'js>,
    queue: std::rc::Weak<RefCell<VecDeque<PendingRequest<'js>>>>,
    operation: NetworkOperation,
) -> rquickjs::Result<Function<'js>> {
    Function::new(ctx.clone(), move |ctx: Ctx<'js>, url: String| {
        let queue = queue
            .upgrade()
            .ok_or_else(|| Exception::throw_type(&ctx, "call ended"))?;
        let mut queue = queue.borrow_mut();
        if url.len() > limits().network_url_bytes || queue.len() >= limits().network_inflight {
            return Err(Exception::throw_range(&ctx, "network request limit"));
        }
        let (promise, resolve, reject) = ctx.promise()?;
        queue.push_back(PendingRequest {
            operation,
            url,
            resolve,
            reject,
        });
        Ok(promise)
    })
}

fn network_exchange(
    request: &Request,
    stdin: &mut impl Read,
    stdout: &mut impl Write,
    index: u32,
    operation: NetworkOperation,
    url: String,
) -> Result<Result<String, Fault>, Fault> {
    let control = Reply::Network {
        identity: request.identity.clone(),
        index,
        operation,
        url,
    };
    write_frame(stdout, &encode_control(&control)?)?;
    let response: NetworkReply = decode_control(&read_frame(stdin, limits().control_bytes)?)?;
    if response.identity != request.identity
        || response.index != index
        || response.bytes > limits().content_bytes
    {
        return Err(Fault::Protocol);
    }
    if let Some(fault) = response.fault {
        if response.bytes != 0 {
            return Err(Fault::Protocol);
        }
        return Ok(Err(fault));
    }
    if response.bytes == 0 {
        return Ok(Ok(String::new()));
    }
    let body = read_frame(stdin, response.bytes)?;
    if body.len() != response.bytes {
        return Err(Fault::Protocol);
    }
    Ok(String::from_utf8(body).map_err(|_| Fault::InvalidResult))
}

fn business_code(fault: Fault) -> &'static str {
    match fault {
        Fault::AuthRequired => "AUTH_REQUIRED",
        Fault::ResourceLimit => "RESOURCE_LIMIT",
        _ => "SOURCE_UNAVAILABLE",
    }
}

fn handler_fault(ctx: &Ctx<'_>) -> Fault {
    match ctx
        .catch()
        .as_string()
        .and_then(|value| value.to_string().ok())
        .as_deref()
    {
        Some("SOURCE_UNAVAILABLE") => Fault::SourceUnavailable,
        Some("AUTH_REQUIRED") => Fault::AuthRequired,
        Some("RESOURCE_LIMIT") => Fault::ResourceLimit,
        _ => Fault::Execution,
    }
}

fn finish<'js>(
    ctx: &Ctx<'js>,
    budget: &Mutex<Budget>,
    value: Value<'js>,
    mut service: impl FnMut() -> Result<bool, Fault>,
) -> Result<Value<'js>, Fault> {
    let Some(promise) = value.as_promise() else {
        return Ok(value);
    };
    loop {
        if let Some(result) = promise.result() {
            return result.map_err(|_| handler_fault(ctx));
        }
        if !service()? && !step(budget, || Ok(ctx.execute_pending_job()))? {
            return Err(Fault::Execution);
        }
    }
}
