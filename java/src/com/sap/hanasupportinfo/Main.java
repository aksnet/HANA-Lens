package com.sap.hanasupportinfo;

import java.awt.Desktop;
import java.net.BindException;
import java.net.URI;
import javax.swing.JOptionPane;

public class Main {

    public static void main(String[] args) {
        // Ensure Swing file dialogs work on headless-configured JVMs
        System.setProperty("java.awt.headless", "false");
        // Use OS-configured proxy (SAP corporate network)
        System.setProperty("java.net.useSystemProxies", "true");

        int port = 7321;
        try {
            HanaLensServer server = new HanaLensServer(port);
            server.start();

            System.out.println("HANA-Lens is running at http://localhost:" + port);
            boolean isMac = System.getProperty("os.name", "").toLowerCase().contains("mac");
            System.out.println("Press " + (isMac ? "⌃C (Control+C)" : "Ctrl+C") + " to stop.");

            // Open default browser after a short startup delay
            if (Desktop.isDesktopSupported()) {
                Desktop desktop = Desktop.getDesktop();
                if (desktop.isSupported(Desktop.Action.BROWSE)) {
                    Thread.sleep(400);
                    desktop.browse(new URI("http://localhost:" + port));
                }
            }

            // Keep JVM alive (server thread pool threads are non-daemon)
            Runtime.getRuntime().addShutdownHook(new Thread(server::stop));

        } catch (BindException e) {
            boolean isMac = System.getProperty("os.name", "").toLowerCase().contains("mac");
            String findCmd  = isMac ? "lsof -i :" + port          : "netstat -ano | findstr :" + port;
            String killCmd  = isMac ? "kill <PID>"                 : "taskkill /PID <PID> /F";
            String msg = "Port " + port + " is already in use.\n\n"
                       + "Another HANA-Lens instance may still be running.\n"
                       + "Close it first, then start again.\n\n"
                       + "To find the process:\n  " + findCmd + "\n\n"
                       + "To stop it:\n  " + killCmd;
            System.err.println("Failed to start HANA-Lens: " + e.getMessage());
            JOptionPane.showMessageDialog(null, msg, "HANA-Lens — Port in use", JOptionPane.ERROR_MESSAGE);
            System.exit(1);
        } catch (Exception e) {
            String msg = "Failed to start HANA-Lens:\n" + e.getMessage();
            System.err.println(msg);
            e.printStackTrace();
            JOptionPane.showMessageDialog(null, msg, "HANA-Lens — Startup error", JOptionPane.ERROR_MESSAGE);
            System.exit(1);
        }
    }
}
