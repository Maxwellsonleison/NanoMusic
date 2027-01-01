using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public sealed class AudioTestDesktop : IDisposable {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Startup {
        public int cb;
        public string reserved, desktop, title;
        public int x, y, width, height, cols, rows, attr, flags;
        public short show, count;
        public IntPtr bytes, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ChildInfo { public IntPtr process, thread; public uint pid, tid; }
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint tid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder value, int length, out int bytes);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string path, StringBuilder cmd, IntPtr proc, IntPtr thread,
        bool inherit, uint flags, IntPtr env, string cwd, ref Startup startup, out ChildInfo child);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    public static string Current() {
        var name = new StringBuilder(256);
        int bytes;
        if (!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, 512, out bytes))
            throw new Win32Exception();
        return name.ToString();
    }

    IntPtr desktop;
    public System.Diagnostics.Process Client {get; private set;}
    public string Name {get; private set;}

    public AudioTestDesktop(string name, string exe, string args, string cwd) {
        Name = name;
        // No shell activation, desktop switching or input simulation.
        desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x000F01FF, IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception();
        try {
            var start = new Startup { cb = Marshal.SizeOf(typeof(Startup)), desktop = name };
            ChildInfo child;
            if (!CreateProcess(exe, new StringBuilder(args), IntPtr.Zero, IntPtr.Zero, false,
                    0x08000000, IntPtr.Zero, cwd, ref start, out child))
                throw new Win32Exception();
            try {
                Client = System.Diagnostics.Process.GetProcessById((int)child.pid);
                // Keep an open handle throughout, including timeout cleanup.
                if (Client.Handle == IntPtr.Zero) throw new Win32Exception();
            } finally {
                CloseHandle(child.thread);
                CloseHandle(child.process);
            }
        } catch {
            Dispose();
            throw;
        }
    }

    public bool HasPrivateWindowThread() {
        Client.Refresh();
        foreach (System.Diagnostics.ProcessThread thread in Client.Threads) {
            var name = new StringBuilder(256);
            int n;
            var desk = GetThreadDesktop((uint)thread.Id);
            if (desk != IntPtr.Zero && GetUserObjectInformation(desk, 2, name, 512, out n)
                && name.ToString() == Name) return true;
        }
        return false;
    }

    public void Dispose() {
        try {
            if (Client != null) {
                if (!Client.HasExited) {
                    Client.Kill();
                    Client.WaitForExit(5000);
                }
                Client.Dispose();
                Client = null;
            }
        } finally {
            if (desktop != IntPtr.Zero) CloseDesktop(desktop);
            desktop = IntPtr.Zero;
        }
    }
}
