import { net } from 'electron';

import log from '/@/main/logger';
import { configureDlnaSoapClient, type DlnaSoapTransport } from '/@/shared/dlna/soap-client';

const electronTransport: DlnaSoapTransport = (url, headers, body, timeoutMs) =>
    new Promise((resolve, reject) => {
        const request = net.request({ method: 'POST', url });
        const timer = setTimeout(() => {
            request.abort();
            reject(new Error(`SOAP request timed out after ${timeoutMs} ms`));
        }, timeoutMs);

        for (const [name, value] of Object.entries(headers)) {
            request.setHeader(name, value);
        }

        request.on('response', (response) => {
            let responseBody = '';
            response.on('data', (chunk) => {
                responseBody += chunk.toString();
            });
            response.on('end', () => {
                clearTimeout(timer);
                resolve({ body: responseBody, status: response.statusCode });
            });
            response.on('error', (error) => {
                clearTimeout(timer);
                reject(error);
            });
        });
        request.on('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        request.write(body);
        request.end();
    });

configureDlnaSoapClient(electronTransport, (message, error) => log.info(message, error));

export * from '/@/shared/dlna/soap-client';
